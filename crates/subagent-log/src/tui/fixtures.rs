//! Renders fixture documents through the real draw path into an in-memory
//! terminal, then checks the screen: tables stay intact at every width, no
//! content is lost, and the layouts stay readable.

use std::fs;
use std::path::PathBuf;
use std::time::SystemTime;

use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use unicode_segmentation::UnicodeSegmentation as _;
use unicode_width::UnicodeWidthStr as _;

use super::{App, Mode, Preview, PreviewKind, render};
use crate::transcript::{Report, Section, Transcript};

/// Panes from a phone-width split to an ultrawide.
pub const WIDTHS: [u16; 8] = [24, 40, 56, 80, 100, 132, 180, 260];

/// Tall enough that no fixture scrolls.
const HEIGHT: u16 = 600;

pub fn markdown_fixtures() -> Vec<(String, String)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/markdown");
    let mut fixtures: Vec<(String, String)> = fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("reading {}: {e}", dir.display()))
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            (name, fs::read_to_string(&path).unwrap())
        })
        .collect();
    fixtures.sort();
    fixtures
}

pub fn report_of(markdown: &str) -> Report {
    Report {
        sections: vec![Section::Closing(markdown.to_string())],
    }
}

/// The preview pane's interior, one string per row, trailing blanks cut.
/// `width` is the whole terminal's width.
pub fn pane(preview: Preview, kind: PreviewKind, width: u16, height: u16) -> Vec<String> {
    let (events, _) = crossbeam_channel::unbounded();
    let (requests, _) = crossbeam_channel::unbounded();
    let mut app = App::new(
        "/home/u".into(),
        "/home/u/proj".into(),
        true,
        "/nonexistent".into(),
        events,
        requests,
    );
    app.mode = Mode::Viewing;
    app.preview_kind = kind;
    app.requested = Some((preview.agent_id.clone(), preview.mtime));
    app.preview = Some(preview);

    let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
    terminal.draw(|frame| app.render(frame)).unwrap();
    interior(terminal.backend().buffer())
}

pub fn preview_with(report: &Report, transcript: &Transcript) -> Preview {
    Preview {
        agent_id: "fixture".to_string(),
        mtime: SystemTime::UNIX_EPOCH,
        title: "fixture".to_string(),
        report: render::report_text(report),
        transcript: render::transcript_text(transcript),
    }
}

/// Renders `markdown` as a run's closing report.
pub fn report_pane(markdown: &str, width: u16) -> Vec<String> {
    pane(
        preview_with(&report_of(markdown), &Transcript::default()),
        PreviewKind::Report,
        width,
        HEIGHT,
    )
}

pub fn transcript_pane(transcript: &Transcript, width: u16) -> Vec<String> {
    pane(
        preview_with(&Report { sections: vec![] }, transcript),
        PreviewKind::Transcript,
        width,
        HEIGHT,
    )
}

/// Interior of the preview block: inside the border, below the header row,
/// above the footer row. Trailing empty rows are dropped.
fn interior(buffer: &Buffer) -> Vec<String> {
    let area = buffer.area;
    let mut rows: Vec<String> = (2..area.height.saturating_sub(2))
        .map(|y| {
            let mut row = String::new();
            let mut x = 1;
            while x < area.width.saturating_sub(1) {
                let symbol = buffer[(x, y)].symbol();
                row.push_str(symbol);
                x += u16::try_from(symbol.width().max(1)).unwrap();
            }
            row.trim_end().to_string()
        })
        .collect();
    while rows.last().is_some_and(String::is_empty) {
        rows.pop();
    }
    rows
}

const GLYPHS: &str = "┌┐└┘├┤┬┴┼";

/// Each grapheme cluster of `line` with the display column it starts at.
fn clusters(line: &str) -> Vec<(usize, &str)> {
    let mut col = 0;
    line.graphemes(true)
        .map(|g| {
            let at = col;
            col += g.width();
            (at, g)
        })
        .collect()
}

/// Display column of every cluster in `line` matching `wanted`.
fn columns(line: &str, wanted: impl Fn(char) -> bool) -> Vec<usize> {
    clusters(line)
        .into_iter()
        .filter(|(_, g)| g.chars().next().is_some_and(&wanted))
        .map(|(col, _)| col)
        .collect()
}

fn is_border_line(line: &str) -> bool {
    line.chars().any(|c| GLYPHS.contains(c))
}

/// Everything wrong with the tables on `screen`. A table is a `┌...┐` row
/// through its `└...┘` row; every row between must start and end at the same
/// columns, with a `│` under each `┬` of the top border. Border glyphs
/// anywhere else are fragments of a table that was torn apart.
pub fn table_defects(screen: &[String]) -> Vec<String> {
    let mut defects = Vec::new();
    let mut i = 0;
    while i < screen.len() {
        let line = &screen[i];
        let tops = columns(line, |c| c == '┌');
        if tops.is_empty() {
            if is_border_line(line) {
                defects.push(format!("row {i}: stray border glyphs: {line}"));
            }
            i += 1;
            continue;
        }
        let left = tops[0];
        let Some(right) = columns(line, |c| c == '┐').last().copied() else {
            defects.push(format!("row {i}: top border never closes: {line}"));
            i += 1;
            continue;
        };
        let seams = columns(line, |c| c == '┬');

        let mut closed = false;
        let mut j = i + 1;
        while j < screen.len() {
            let row = &screen[j];
            let row_clusters = clusters(row);
            let glyph_at = |col: usize| {
                row_clusters
                    .iter()
                    .find(|(at, _)| *at == col)
                    .and_then(|(_, g)| g.chars().next())
            };
            let ok_left = glyph_at(left).is_some_and(|c| "│├└".contains(c));
            let ok_right = glyph_at(right).is_some_and(|c| "│┤┘".contains(c));
            if !ok_left || !ok_right {
                defects.push(format!(
                    "row {j}: table edge broken (cols {left}..{right}): {row}"
                ));
                break;
            }
            let seam_glyphs: Vec<Option<char>> = seams.iter().map(|&c| glyph_at(c)).collect();
            let is_rule = row.chars().any(|c| "├└".contains(c));
            let want = if row.contains('└') { '┴' } else { '┼' };
            for (seam, glyph) in seams.iter().zip(&seam_glyphs) {
                let good = if is_rule {
                    *glyph == Some(want)
                } else {
                    *glyph == Some('│')
                };
                if !good {
                    defects.push(format!("row {j}: seam at col {seam} broken: {row}"));
                }
            }
            if row.contains('└') {
                closed = true;
                break;
            }
            j += 1;
        }
        if !closed {
            defects.push(format!("row {i}: table never reaches its bottom border"));
        }
        i = j + 1;
    }
    defects
}

/// Non-space, non-border characters, sorted, for comparing the text a
/// document holds against the text a screen shows.
pub fn ink(text: &str) -> Vec<char> {
    let mut chars: Vec<char> = text
        .chars()
        .filter(|c| !c.is_whitespace() && !"│─┌┐└┘├┤┬┴┼".contains(*c))
        .collect();
    chars.sort_unstable();
    chars
}

#[cfg(test)]
mod tests {
    use super::*;
    use assert2::check;
    use std::io::Cursor;

    /// Widths snapshotted for every fixture: narrow, split-view and wide.
    const SNAPSHOT_WIDTHS: [u16; 4] = [44, 84, 140, 190];

    fn screen_text(screen: &[String]) -> String {
        screen.join("\n") + "\n"
    }

    #[test]
    fn tables_survive_every_width() {
        let mut failures = Vec::new();
        for (name, markdown) in markdown_fixtures()
            .iter()
            .filter(|(n, _)| n.starts_with("table_"))
        {
            for width in WIDTHS {
                let defects = table_defects(&report_pane(markdown, width));
                if !defects.is_empty() {
                    failures.push(format!("{name} @ {width}: {}", defects[0]));
                }
            }
        }
        check!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn defect_checker_flags_a_torn_table() {
        let torn = vec![
            "┌──┬──┐".to_string(),
            "│ a│ b".to_string(),
            "└──┴──┘".to_string(),
        ];
        check!(!table_defects(&torn).is_empty());
        let sound = vec![
            "┌──┬──┐".to_string(),
            "│ a│ b│".to_string(),
            "└──┴──┘".to_string(),
        ];
        check!(table_defects(&sound).is_empty());
    }

    /// Cell text of every row of the fixture's tables, markup-free fixtures only.
    fn table_cell_ink(markdown: &str) -> Vec<char> {
        let cells: String = markdown
            .lines()
            .filter(|l| l.trim_start().starts_with('|'))
            .filter(|l| !l.chars().all(|c| "|-: ".contains(c)))
            .flat_map(|l| l.chars().filter(|&c| c != '|'))
            .collect();
        ink(&cells)
    }

    fn remove_all(from: &[char], remove: &[char]) -> Vec<char> {
        let mut out = from.to_vec();
        for r in remove {
            if let Some(at) = out.iter().position(|c| c == r) {
                out.remove(at);
            }
        }
        out
    }

    fn contains_all(have: &[char], want: &[char]) -> bool {
        let mut have = have.iter().peekable();
        want.iter().all(|w| {
            while have.next_if(|h| *h < w).is_some() {}
            have.next_if(|h| *h == w).is_some()
        })
    }

    #[test]
    fn narrowing_a_table_never_drops_text() {
        const PLAIN: [&str; 7] = [
            "table_simple",
            "table_aligned",
            "table_many_cols",
            "table_matrix_20",
            "table_long_tokens",
            "table_one_col",
            "table_wide_chars",
        ];
        let mut lost = Vec::new();
        for (name, markdown) in markdown_fixtures()
            .iter()
            .filter(|(n, _)| PLAIN.contains(&n.as_str()))
        {
            let want = table_cell_ink(markdown);
            // Records title each row by its first cell, so that column's
            // header is the one piece of text they do not repeat.
            let corner = markdown
                .lines()
                .find(|l| l.starts_with('|'))
                .and_then(|l| l.split('|').nth(1))
                .map(ink)
                .unwrap_or_default();
            let want_records = remove_all(&want, &corner);
            for width in WIDTHS {
                let screen = report_pane(markdown, width).join("\n");
                let expected = if screen.contains('\u{258e}') {
                    &want_records
                } else {
                    &want
                };
                let have = ink(&screen);
                if !contains_all(&have, expected) {
                    lost.push(format!("{name} @ {width}"));
                }
            }
        }
        check!(lost.is_empty(), "text missing from: {}", lost.join(", "));
    }

    #[test]
    fn control_characters_never_reach_the_screen() {
        let markdown = fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/markdown/prose_control_chars.md"),
        )
        .unwrap();
        let screen = report_pane(&markdown, 80).join("\n");
        check!(screen.contains("Tabs:   one"), "{screen}");
        check!(screen.contains("red green done"), "{screen}");
        check!(!screen.contains("[31m"), "{screen}");
    }

    #[test]
    fn dollar_signs_are_not_swallowed_as_math() {
        let screen = report_pane("Costs are $5 and $10 per seat, set $HOME first.", 80).join("\n");
        check!(
            screen.contains("$5 and $10 per seat, set $HOME first."),
            "{screen}"
        );
    }

    #[test]
    fn every_fixture_renders_at_every_width() {
        for (_, markdown) in markdown_fixtures() {
            for width in WIDTHS.into_iter().chain([3, 8, 12]) {
                let _ = report_pane(&markdown, width);
            }
        }
    }

    #[test]
    fn markdown_snapshots() {
        for (name, markdown) in markdown_fixtures() {
            for width in SNAPSHOT_WIDTHS {
                let screen = screen_text(&report_pane(&markdown, width + 2));
                insta::assert_snapshot!(format!("{name}@{width}"), screen);
            }
        }
    }

    fn jsonl(lines: &[serde_json::Value]) -> Transcript {
        let text = lines
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        Transcript::parse(Cursor::new(text))
    }

    fn user_text(text: &str) -> serde_json::Value {
        serde_json::json!({"type": "user", "message": {"content": text}})
    }

    fn assistant(block: &serde_json::Value) -> serde_json::Value {
        serde_json::json!({"type": "assistant", "message": {"content": [block]}})
    }

    fn say(text: &str) -> serde_json::Value {
        assistant(&serde_json::json!({"type": "text", "text": text}))
    }

    fn call(id: &str, name: &str, input: &serde_json::Value) -> serde_json::Value {
        assistant(&serde_json::json!({"type": "tool_use", "id": id, "name": name, "input": input}))
    }

    fn result(id: &str, content: &str, is_error: bool) -> serde_json::Value {
        serde_json::json!({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": id, "content": content, "is_error": is_error}
        ]}})
    }

    fn fixture(name: &str) -> String {
        markdown_fixtures()
            .into_iter()
            .find(|(n, _)| n == name)
            .unwrap_or_else(|| panic!("no fixture {name}"))
            .1
    }

    fn scenarios() -> Vec<(&'static str, Transcript)> {
        let long_line = "word ".repeat(300);
        vec![
            (
                "handback_with_table",
                jsonl(&[
                    user_text("Audit the catalog."),
                    call("t1", "Read", &serde_json::json!({"file_path": "/a/b.rs"})),
                    result("t1", "fn main() {}", false),
                    call(
                        "h1",
                        "SubagentHandback",
                        &serde_json::json!({"message": fixture("table_audit_report")}),
                    ),
                    result("h1", "Handback delivered.", false),
                    say("Done, see the handback above."),
                ]),
            ),
            (
                "messy_tool_output",
                jsonl(&[
                    user_text("Run it."),
                    call(
                        "t1",
                        "Bash",
                        &serde_json::json!({"command": "make\ttest\nwith newline"}),
                    ),
                    result(
                        "t1",
                        "\u{1b}[31merror\u{1b}[0m:\tfailed\r\nline two\ttabbed\n\u{1b}]0;title\u{7}after",
                        true,
                    ),
                    call("t2", "Grep", &serde_json::json!({"pattern": long_line})),
                    result("t2", &long_line, false),
                    say("日本語の結果 🚀"),
                ]),
            ),
            (
                "several_handbacks",
                jsonl(&[
                    user_text("Two parts."),
                    call(
                        "h1",
                        "SubagentHandback",
                        &serde_json::json!({"message": fixture("table_simple")}),
                    ),
                    result("h1", "ok", false),
                    call(
                        "h2",
                        "SubagentHandback",
                        &serde_json::json!({"message": fixture("table_many_cols")}),
                    ),
                    result("h2", "refused: caller is gone", true),
                    say(&fixture("prose_mixed")),
                ]),
            ),
            (
                "interrupted",
                jsonl(&[
                    user_text("Start."),
                    call(
                        "t1",
                        "Bash",
                        &serde_json::json!({"command": "sleep 1000 && echo this is a very long command line that goes on"}),
                    ),
                ]),
            ),
            (
                "send_message_table",
                jsonl(&[
                    user_text("Ask."),
                    call(
                        "m1",
                        "SendMessage",
                        &serde_json::json!({"to": "parent", "message": fixture("table_in_list")}),
                    ),
                ]),
            ),
            ("empty", jsonl(&[])),
        ]
    }

    #[test]
    fn transcript_scenarios_hold_up_at_every_width() {
        for (name, transcript) in scenarios() {
            for width in WIDTHS {
                let report = pane(
                    preview_with(&transcript.report(), &transcript),
                    PreviewKind::Report,
                    width,
                    HEIGHT,
                );
                let full = transcript_pane(&transcript, width);
                for (kind, screen) in [("report", report), ("transcript", full)] {
                    let defects = table_defects(&screen);
                    check!(
                        defects.is_empty(),
                        "{name} {kind} @ {width}: {:?}",
                        defects.first()
                    );
                    check!(
                        !screen.join("\n").contains('\u{1b}'),
                        "{name} {kind} @ {width} leaked an escape"
                    );
                }
            }
        }
    }

    #[test]
    fn transcript_snapshots() {
        for (name, transcript) in scenarios() {
            for width in [60_u16, 120] {
                let report = pane(
                    preview_with(&transcript.report(), &transcript),
                    PreviewKind::Report,
                    width + 2,
                    HEIGHT,
                );
                insta::assert_snapshot!(format!("report_{name}@{width}"), screen_text(&report));
                insta::assert_snapshot!(
                    format!("transcript_{name}@{width}"),
                    screen_text(&transcript_pane(&transcript, width + 2))
                );
            }
        }
    }

    /// Every real subagent transcript under `SUBAGENT_LOG_CORPUS` (default
    /// `~/.claude/projects`). Not committed fixtures: run with
    /// `cargo nextest run --run-ignored only real_transcripts`.
    #[test]
    #[ignore = "reads the local transcript store"]
    fn real_transcripts() {
        let root = std::env::var_os("SUBAGENT_LOG_CORPUS").map_or_else(
            || PathBuf::from(std::env::var("HOME").unwrap()).join(".claude/projects"),
            PathBuf::from,
        );
        let mut files = Vec::new();
        for project in fs::read_dir(&root).unwrap().flatten() {
            for session in fs::read_dir(project.path()).into_iter().flatten().flatten() {
                let dir = session.path().join("subagents");
                for file in fs::read_dir(dir).into_iter().flatten().flatten() {
                    files.push(file.path());
                }
            }
        }
        let started = std::time::Instant::now();
        let (mut tables, mut bad) = (0, Vec::new());
        for path in &files {
            let Ok(transcript) = Transcript::load(path) else {
                continue;
            };
            for doc in [
                render::report_text(&transcript.report()),
                render::transcript_text(&transcript),
            ] {
                for width in [28_u16, 60, 100, 160] {
                    for table in doc.tables(width) {
                        tables += 1;
                        let defects = table_defects(&table);
                        let wide = table.iter().any(|l| {
                            unicode_width::UnicodeWidthStr::width(l.as_str()) > usize::from(width)
                        });
                        if wide || !defects.is_empty() {
                            bad.push(format!(
                                "{} @ {width}: {:?}",
                                path.display(),
                                defects.first()
                            ));
                        }
                    }
                    let _ = doc.layout(width);
                }
            }
        }
        eprintln!(
            "{} transcripts, {tables} table layouts, {:?}",
            files.len(),
            started.elapsed()
        );
        check!(
            bad.is_empty(),
            "{} bad:\n{}",
            bad.len(),
            bad[..bad.len().min(10)].join("\n")
        );
    }
}
