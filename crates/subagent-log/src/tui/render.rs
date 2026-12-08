//! Turns a parsed transcript into styled text. Runs on the preview worker
//! thread so the UI thread only ever draws finished lines.

use ratatui::style::{Color, Modifier, Style, Stylize as _};
use ratatui::text::{Line, Span};

use super::doc::{self, Block, Doc};
use super::sanitize::clean;
use crate::transcript::{Delivery, Entry, Report, Section, Transcript};

const RULE: &str = "\u{2500}\u{2500}";

pub fn report_text(report: &Report) -> Doc {
    // A lone closing message is the whole report; anything else says how
    // it was delivered.
    let labelled = !matches!(report.sections.as_slice(), [Section::Closing(_)]);
    let mut doc = Doc::default();

    for (i, section) in report.sections.iter().enumerate() {
        if i > 0 {
            doc.push_lines(vec![Line::default()]);
        }
        if labelled {
            doc.push_lines(vec![
                section_header(section, report.sections.len() == 1),
                Line::default(),
            ]);
        }
        match section {
            Section::Inconclusive(last_seen) => {
                doc.push_lines(vec![Line::from(clean(last_seen)).dim()]);
            }
            Section::Handback { text, .. }
            | Section::SendMessage(text)
            | Section::Closing(text) => doc.push_blocks(markdown(text)),
        }
    }
    doc
}

fn section_header(section: &Section, alone: bool) -> Line<'static> {
    let (title, style) = match section {
        Section::Handback { delivery, .. } => (
            section.title(),
            match delivery {
                Delivery::Delivered => Style::new().fg(Color::Green),
                Delivery::Failed => Style::new().fg(Color::Red),
                Delivery::Unconfirmed => Style::new().fg(Color::Yellow),
            },
        ),
        Section::SendMessage(_) => (section.title(), Style::new().fg(Color::Yellow)),
        Section::Inconclusive(_) if alone => (
            "inconclusive: did not close normally".to_string(),
            Style::new().fg(Color::Red),
        ),
        Section::Closing(_) | Section::Inconclusive(_) => {
            (section.title(), Style::new().add_modifier(Modifier::DIM))
        }
    };
    Line::from(format!("{RULE} {title} {RULE}")).style(style.add_modifier(Modifier::BOLD))
}

pub fn transcript_text(transcript: &Transcript) -> Doc {
    let mut doc = Doc::default();
    let mut seen_prompt = false;

    for entry in &transcript.entries {
        match entry {
            Entry::User(text) => {
                let title = if seen_prompt {
                    "message from caller"
                } else {
                    "prompt"
                };
                seen_prompt = true;
                block_header(&mut doc, title, Color::Blue);
                doc.push_lines(
                    clean(text)
                        .lines()
                        .map(|l| Line::from(l.to_string()).dim())
                        .collect(),
                );
            }
            Entry::Text(text) => {
                block_header(&mut doc, "assistant", Color::Cyan);
                doc.push_blocks(markdown(text));
            }
            Entry::ToolCall { name, summary } => {
                let mut spans = vec![
                    Span::styled("  \u{203a} ", Style::new().fg(Color::DarkGray)),
                    Span::styled(clean(name), Style::new().fg(Color::Yellow)),
                ];
                if !summary.is_empty() {
                    spans.push(Span::styled(
                        format!("  {}", clean(summary).replace('\n', " ")),
                        Style::new().fg(Color::DarkGray),
                    ));
                }
                doc.push_lines(vec![Line::from(spans)]);
            }
            Entry::ToolResult { text, is_error } => {
                let style = if *is_error {
                    Style::new().fg(Color::Red)
                } else {
                    Style::new().fg(Color::DarkGray)
                };
                doc.push_code(
                    clean(text)
                        .lines()
                        .map(|l| {
                            Line::from(vec![Span::raw("    "), Span::styled(l.to_string(), style)])
                        })
                        .collect(),
                );
            }
            Entry::Handback { text, delivery } => {
                let (label, color) = match delivery {
                    Delivery::Delivered => ("handback", Color::Green),
                    Delivery::Failed => ("handback (not delivered)", Color::Red),
                    Delivery::Unconfirmed => ("handback (delivery unconfirmed)", Color::Yellow),
                };
                block_header(&mut doc, label, color);
                doc.push_blocks(markdown(text));
            }
            Entry::SendMessage { to, text } => {
                let label = if to.is_empty() {
                    "SendMessage".to_string()
                } else {
                    format!("SendMessage to {}", clean(to).replace('\n', " "))
                };
                block_header(&mut doc, &label, Color::Yellow);
                doc.push_blocks(markdown(text));
            }
        }
    }

    if doc.is_empty() {
        doc.push_lines(vec![Line::from("(empty transcript)").dim()]);
    }
    doc
}

/// A blank separator (except at the very top) and a bold coloured label.
fn block_header(doc: &mut Doc, title: &str, color: Color) {
    let mut lines = Vec::new();
    if !doc.is_empty() {
        lines.push(Line::default());
    }
    lines.push(Line::from(format!("{RULE} {title} {RULE}")).style(Style::new().fg(color).bold()));
    doc.push_lines(lines);
}

fn markdown(source: &str) -> Vec<Block> {
    doc::markdown(&clean(source))
}

#[cfg(test)]
mod tests {
    use super::*;
    use assert2::check;

    fn plain(doc: &Doc) -> String {
        doc.plain(80)
    }

    #[test]
    fn lone_closing_message_has_no_header() {
        let report = Report {
            sections: vec![Section::Closing("hello".to_string())],
        };
        check!(plain(&report_text(&report)).trim() == "hello");
    }

    #[test]
    fn several_sections_each_get_a_header() {
        let report = Report {
            sections: vec![
                Section::Handback {
                    number: 1,
                    total: 2,
                    text: "first".to_string(),
                    delivery: Delivery::Delivered,
                },
                Section::Handback {
                    number: 2,
                    total: 2,
                    text: "second".to_string(),
                    delivery: Delivery::Failed,
                },
            ],
        };
        let rendered = plain(&report_text(&report));
        check!(rendered.contains("handback 1/2"));
        check!(rendered.contains("handback 2/2 (not delivered)"));
        check!(rendered.contains("first"));
        check!(rendered.contains("second"));
    }

    #[test]
    fn lone_inconclusive_says_so_in_the_header() {
        let report = Report {
            sections: vec![Section::Inconclusive("(stuck)".to_string())],
        };
        let rendered = plain(&report_text(&report));
        check!(rendered.contains("inconclusive: did not close normally"));
        check!(rendered.contains("(stuck)"));
    }

    #[test]
    fn transcript_labels_the_first_user_entry_as_the_prompt() {
        let transcript = Transcript {
            entries: vec![
                Entry::User("do it".to_string()),
                Entry::User("also this".to_string()),
            ],
        };
        let rendered = plain(&transcript_text(&transcript));
        check!(rendered.contains("prompt"));
        check!(rendered.contains("message from caller"));
    }

    #[test]
    fn empty_transcript_still_renders_something() {
        check!(plain(&transcript_text(&Transcript::default())).contains("empty transcript"));
    }
}
