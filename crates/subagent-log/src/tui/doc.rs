//! Markdown turned into something that can be laid out for any pane width.
//!
//! `tui-markdown` renders everything except tables well, but it draws a
//! table at its natural width, which tears apart when the pane is narrower.
//! So tables are cut out of the source before it goes there, leaving a
//! placeholder paragraph that is swapped for a [`Table`] afterwards; the
//! surrounding list or quote indentation then comes from the placeholder's line.

use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

use super::flow::{self, BREAK};
use super::sanitize::{MARK_CLOSE, MARK_OPEN};
use super::table::{Cell, Table};

pub enum Block {
    /// Prose, wrapped to the pane with list and quote indentation kept.
    Lines(Vec<Line<'static>>),
    /// A fenced code block, fences included. Cut at the pane edge, never
    /// reflowed.
    Code(Vec<Line<'static>>),
    Table(TableBlock),
}

pub struct TableBlock {
    pub table: Table,
    /// What sat in front of the table on its first line: a list marker or
    /// quote bar.
    first_prefix: Vec<Span<'static>>,
    /// The same indentation for the lines after the first.
    rest_prefix: Vec<Span<'static>>,
}

/// Styled blocks that lay themselves out for a given width.
#[derive(Default)]
pub struct Doc {
    blocks: Vec<Block>,
}

impl Doc {
    #[must_use]
    pub fn from_lines(lines: Vec<Line<'static>>) -> Self {
        Self {
            blocks: vec![Block::Lines(lines)],
        }
    }

    pub fn push_lines(&mut self, lines: Vec<Line<'static>>) {
        match self.blocks.last_mut() {
            Some(Block::Lines(existing)) => existing.extend(lines),
            _ => self.blocks.push(Block::Lines(lines)),
        }
    }

    /// Lines shown as they are, spaces kept, cut rather than reflowed.
    pub fn push_code(&mut self, lines: Vec<Line<'static>>) {
        self.blocks.push(Block::Code(lines));
    }

    pub fn push_blocks(&mut self, blocks: Vec<Block>) {
        for block in blocks {
            match block {
                Block::Lines(lines) => self.push_lines(lines),
                other => self.blocks.push(other),
            }
        }
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.blocks
            .iter()
            .all(|b| matches!(b, Block::Lines(l) if l.is_empty()))
    }

    /// The document as lines for a pane `width` columns wide. Tables fit
    /// `width`; other lines are left for the pane to wrap.
    #[must_use]
    pub fn layout(&self, width: u16) -> Vec<Line<'static>> {
        let mut out = Vec::new();
        for block in &self.blocks {
            match block {
                Block::Lines(lines) => {
                    for line in lines {
                        out.extend(wrap_prose(line, usize::from(width)));
                    }
                }
                Block::Code(lines) => {
                    for line in lines {
                        out.extend(wrap_code(line, usize::from(width)));
                    }
                }
                Block::Table(t) => {
                    let indent = t.first_prefix.iter().map(Span::width).sum::<usize>();
                    let avail = usize::from(width).saturating_sub(indent);
                    for (i, line) in t.table.layout(avail).into_iter().enumerate() {
                        let prefix = if i == 0 {
                            &t.first_prefix
                        } else {
                            &t.rest_prefix
                        };
                        let mut spans = prefix.clone();
                        spans.extend(line.spans);
                        out.push(Line::from(spans));
                    }
                }
            }
        }
        out
    }

    /// Each table laid out for `width`, as plain strings, for tests.
    #[cfg(test)]
    pub fn tables(&self, width: u16) -> Vec<Vec<String>> {
        self.blocks
            .iter()
            .filter_map(|b| match b {
                Block::Table(t) => Some(
                    t.table
                        .layout(usize::from(width))
                        .iter()
                        .map(|l| l.spans.iter().map(|s| s.content.as_ref()).collect())
                        .collect(),
                ),
                _ => None,
            })
            .collect()
    }

    /// The laid-out text as plain strings, for tests.
    #[cfg(test)]
    pub fn plain(&self, width: u16) -> String {
        self.layout(width)
            .iter()
            .map(|l| {
                l.spans
                    .iter()
                    .map(|s| s.content.as_ref())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

fn parse_options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_GFM
}

/// Renders markdown, with tables kept apart for width-aware layout.
#[must_use]
pub fn markdown(source: &str) -> Vec<Block> {
    let (stripped, tables) = prepare(source);
    let text = tui_markdown::from_str(&stripped);
    let mut tables = tables.into_iter();

    let mut blocks = Vec::new();
    let mut run: Vec<Line<'static>> = Vec::new();
    let mut code: Option<Vec<Line<'static>>> = None;
    let mut after_table = false;
    for line in text.lines {
        let line = own(line);
        let fence = line
            .spans
            .first()
            .is_some_and(|s| s.content.starts_with("```"));

        if let Some(open) = code.as_mut() {
            open.push(line);
            if fence {
                blocks.push(Block::Code(code.take().unwrap_or_default()));
            }
            continue;
        }
        if fence {
            flush(&mut blocks, &mut run);
            code = Some(vec![line]);
            after_table = false;
            continue;
        }
        if let Some(prefix) = split_placeholder(&line)
            && let Some((table, indent)) = tables.next()
        {
            flush(&mut blocks, &mut run);
            // The renderer indents only a list item's first line, so the
            // author's own indentation is what carries the rest.
            let rest = continuation(&indent);
            let first = if prefix.is_empty() {
                vec![Span::raw(rest.clone())]
            } else {
                prefix
            };
            blocks.push(Block::Table(TableBlock {
                rest_prefix: vec![Span::raw(rest)],
                first_prefix: first,
                table,
            }));
            after_table = true;
            continue;
        }
        if after_table && !line.spans.is_empty() {
            run.push(Line::default());
        }
        after_table = false;
        run.push(line);
    }
    if let Some(open) = code {
        blocks.push(Block::Code(open));
    }
    flush(&mut blocks, &mut run);
    blocks
}

fn flush(blocks: &mut Vec<Block>, run: &mut Vec<Line<'static>>) {
    if !run.is_empty() {
        blocks.push(Block::Lines(std::mem::take(run)));
    }
}

/// `line` wrapped to `width`. A wrapped list item or quote line continues
/// under its text, not under its marker.
fn wrap_prose(line: &Line<'static>, width: usize) -> Vec<Line<'static>> {
    if line.width() <= width {
        return vec![line.clone()];
    }
    let spans = split_leading_space(&line.spans);
    let (lead, indent) = hanging(&spans);
    let lead_width: usize = spans[..lead].iter().map(Span::width).sum();
    let (lead, indent, lead_width) = if lead_width + 4 > width {
        (0, Vec::new(), 0)
    } else {
        (lead, indent, lead_width)
    };

    flow::wrap(&spans[lead..], width - lead_width)
        .into_iter()
        .enumerate()
        .map(|(i, content)| {
            let mut row = if i == 0 {
                spans[..lead].to_vec()
            } else {
                indent.clone()
            };
            row.extend(content);
            Line {
                style: line.style,
                alignment: line.alignment,
                spans: row,
            }
        })
        .collect()
}

/// A line cut at the pane edge, each row keeping the line's own indentation.
fn wrap_code(line: &Line<'static>, width: usize) -> Vec<Line<'static>> {
    if line.width() <= width {
        return vec![line.clone()];
    }
    let split = split_leading_space(&line.spans);
    let indent = split
        .first()
        .filter(|s| s.content.chars().all(|c| c == ' '))
        .map_or(0, Span::width)
        .min(width / 2);
    let body = if indent > 0 { &split[1..] } else { &split[..] };
    flow::split_hard(body, width - indent)
        .into_iter()
        .map(|rest| {
            let mut spans = vec![Span::raw(" ".repeat(indent))];
            spans.extend(rest);
            Line {
                style: line.style,
                alignment: line.alignment,
                spans,
            }
        })
        .collect()
}

/// `spans` with leading spaces of the first span made a span of their own.
fn split_leading_space(spans: &[Span<'static>]) -> Vec<Span<'static>> {
    let Some(first) = spans.first() else {
        return Vec::new();
    };
    let text = first.content.as_ref();
    let rest = text.trim_start_matches(' ');
    let spaces = text.len() - rest.len();
    if spaces == 0 || rest.is_empty() {
        return spans.to_vec();
    }
    let mut out = vec![
        Span::styled(" ".repeat(spaces), first.style),
        Span::styled(rest.to_string(), first.style),
    ];
    out.extend(spans[1..].iter().cloned());
    out
}

/// How many leading spans of a rendered line are indentation, quote bars or
/// a list marker, and what the following lines of the same item start with.
fn hanging(spans: &[Span<'static>]) -> (usize, Vec<Span<'static>>) {
    let mut indent = Vec::new();
    let mut lead = 0;
    for span in spans {
        let text = span.content.as_ref();
        if !text.is_empty() && text.chars().all(|c| c == ' ' || c == '>') {
            indent.push(span.clone());
        } else if is_marker(text) {
            indent.push(Span::raw(" ".repeat(span.width())));
            lead += 1;
            break;
        } else {
            break;
        }
        lead += 1;
    }
    if lead >= spans.len() {
        return (0, Vec::new());
    }
    (lead, indent)
}

/// `- `, `* `, `12. ` or `- [x] `, optionally indented.
fn is_marker(text: &str) -> bool {
    if text.trim() == "\u{203a}" && text.ends_with(' ') {
        return true;
    }
    let rest = text.trim_start_matches(' ');
    let rest = rest.strip_suffix(' ').unwrap_or("");
    if text.len() == rest.len() {
        return false;
    }
    let rest = rest
        .strip_suffix("[ ]")
        .or_else(|| rest.strip_suffix("[x]"))
        .or_else(|| rest.strip_suffix("[X]"))
        .map_or(rest, str::trim_end);
    matches!(rest, "-" | "*" | "+")
        || rest
            .strip_suffix(['.', ')'])
            .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

fn own(line: Line<'_>) -> Line<'static> {
    Line {
        style: line.style,
        alignment: line.alignment,
        spans: line
            .spans
            .into_iter()
            .map(|span| Span::styled(span.content.into_owned(), span.style))
            .collect(),
    }
}

fn placeholder(index: usize) -> String {
    format!("{MARK_OPEN}{index}{MARK_CLOSE}")
}

/// The spans in front of the table placeholder, when `line` is one.
fn split_placeholder(line: &Line<'static>) -> Option<Vec<Span<'static>>> {
    let at = line
        .spans
        .iter()
        .position(|s| s.content.contains(MARK_OPEN))?;
    let mut prefix: Vec<Span<'static>> = line.spans[..at].to_vec();
    let before = line.spans[at]
        .content
        .split(MARK_OPEN)
        .next()
        .unwrap_or_default();
    if !before.is_empty() {
        prefix.push(Span::styled(before.to_string(), line.spans[at].style));
    }
    Some(prefix)
}

/// Quote bars repeat down the table; list markers become blank indentation.
fn continuation(indent: &str) -> String {
    indent
        .chars()
        .map(|c| if c == '>' { c } else { ' ' })
        .collect()
}

/// Source rewritten for `tui-markdown`: every table becomes a placeholder
/// paragraph (returned in source order, with the text in front of it on its
/// line), and every top-level indented code block becomes a fenced one,
/// since the renderer runs an indented block's lines together.
fn prepare(source: &str) -> (String, Vec<(Table, String)>) {
    let mut out = String::with_capacity(source.len());
    let mut tables = Vec::new();
    let mut copied = 0;

    let mut parser = Parser::new_ext(source, parse_options()).into_offset_iter();
    while let Some((event, range)) = parser.next() {
        let line_start = source[..range.start].rfind('\n').map_or(0, |i| i + 1);
        match event {
            Event::Start(Tag::Table(alignments)) => {
                let mut builder = TableBuilder::new(alignments);
                let mut end = range.end;
                for (event, range) in parser.by_ref() {
                    end = range.end;
                    if matches!(event, Event::End(TagEnd::Table)) {
                        break;
                    }
                    builder.event(event);
                }
                let end = source[..end].trim_end_matches('\n').len().max(range.start);
                out.push_str(&source[copied..range.start]);
                out.push_str(&placeholder(tables.len()));
                copied = end;
                tables.push((
                    builder.finish(),
                    source[line_start..range.start].to_string(),
                ));
            }
            Event::Start(Tag::CodeBlock(CodeBlockKind::Indented)) => {
                let mut body = String::new();
                for (event, _) in parser.by_ref() {
                    match event {
                        Event::Text(text) => body.push_str(&text),
                        Event::End(TagEnd::CodeBlock) => break,
                        _ => {}
                    }
                }
                let top_level = source[line_start..range.start]
                    .chars()
                    .all(|c| c == ' ' && range.start - line_start <= 4);
                if top_level {
                    let longest_run = body.split(|c| c != '`').map(str::len).max().unwrap_or(0);
                    let fence = "`".repeat(longest_run.max(2) + 1);
                    out.push_str(&source[copied..line_start]);
                    out.push_str(&fence);
                    out.push('\n');
                    out.push_str(&body);
                    if !body.ends_with('\n') {
                        out.push('\n');
                    }
                    out.push_str(&fence);
                    out.push('\n');
                    copied = range.end;
                }
            }
            _ => {}
        }
    }
    out.push_str(&source[copied..]);
    (out, tables)
}

struct TableBuilder {
    table: Table,
    row: Vec<Cell>,
    cell: Cell,
    styles: Vec<Style>,
    links: Vec<String>,
}

fn code_style() -> Style {
    Style::new().fg(Color::White).bg(Color::Black)
}

fn link_style() -> Style {
    Style::new()
        .fg(Color::Blue)
        .add_modifier(Modifier::UNDERLINED)
}

fn is_line_break_tag(html: &str) -> bool {
    let tag = html.trim().trim_start_matches('<').trim_end_matches('>');
    let tag = tag.trim_end_matches('/').trim();
    tag.eq_ignore_ascii_case("br")
}

impl TableBuilder {
    fn new(alignments: Vec<pulldown_cmark::Alignment>) -> Self {
        Self {
            table: Table {
                alignments,
                header: Vec::new(),
                rows: Vec::new(),
            },
            row: Vec::new(),
            cell: Vec::new(),
            styles: Vec::new(),
            links: Vec::new(),
        }
    }

    fn style(&self) -> Style {
        self.styles.last().copied().unwrap_or_default()
    }

    fn push(&mut self, text: impl Into<String>, style: Style) {
        self.cell.push(Span::styled(text.into(), style));
    }

    fn push_style(&mut self, add: Style) {
        let merged = self.style().patch(add);
        self.styles.push(merged);
    }

    fn event(&mut self, event: Event<'_>) {
        match event {
            Event::Start(Tag::TableCell) => self.cell.clear(),
            Event::End(TagEnd::TableCell) => self.row.push(std::mem::take(&mut self.cell)),
            Event::End(TagEnd::TableHead) => self.table.header = std::mem::take(&mut self.row),
            Event::End(TagEnd::TableRow) => {
                self.table.rows.push(std::mem::take(&mut self.row));
            }
            Event::Start(Tag::Emphasis) => {
                self.push_style(Style::new().add_modifier(Modifier::ITALIC));
            }
            Event::Start(Tag::Strong) => self.push_style(Style::new().add_modifier(Modifier::BOLD)),
            Event::Start(Tag::Strikethrough) => {
                self.push_style(Style::new().add_modifier(Modifier::CROSSED_OUT));
            }
            Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) => {
                self.links.push(dest_url.into_string());
                self.push_style(link_style());
            }
            Event::End(TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough) => {
                self.styles.pop();
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                self.styles.pop();
                if let Some(url) = self.links.pop().filter(|u| !u.is_empty()) {
                    let style = self.style();
                    self.push(" (", style);
                    self.push(url, style.patch(link_style()));
                    self.push(")", style);
                }
            }
            Event::Text(text) => {
                let style = self.style();
                self.push(text.replace('\n', " "), style);
            }
            Event::Code(code) | Event::InlineMath(code) | Event::DisplayMath(code) => {
                let style = self.style().patch(code_style());
                self.push(code.into_string(), style);
            }
            Event::SoftBreak => {
                let style = self.style();
                self.push(" ", style);
            }
            Event::HardBreak => self.push(BREAK, Style::default()),
            Event::InlineHtml(html) | Event::Html(html) => {
                if is_line_break_tag(&html) {
                    self.push(BREAK, Style::default());
                } else {
                    let style = self.style().patch(Style::new().add_modifier(Modifier::DIM));
                    self.push(html.trim_end_matches('\n').to_string(), style);
                }
            }
            _ => {}
        }
    }

    fn finish(self) -> Table {
        self.table
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use assert2::check;

    fn render(source: &str, width: u16) -> String {
        let mut doc = Doc::default();
        doc.push_blocks(markdown(source));
        doc.plain(width)
    }

    #[test]
    fn text_without_tables_is_one_block() {
        let blocks = markdown("hello\n\nworld");
        check!(blocks.len() == 1);
        check!(matches!(blocks[0], Block::Lines(_)));
    }

    #[test]
    fn a_table_becomes_its_own_block_between_paragraphs() {
        let blocks = markdown("before\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nafter");
        check!(blocks.len() == 3);
        check!(matches!(blocks[1], Block::Table(_)));
    }

    #[test]
    fn the_table_is_laid_out_for_the_width_given() {
        let source =
            "| Name | Notes |\n|---|---|\n| x | a rather long note that cannot stay on one row |\n";
        let wide = render(source, 100);
        let narrow = render(source, 30);
        let text_rows = |out: &str| {
            out.lines()
                .filter(|l| l.starts_with('│') && !l.trim_matches(['│', ' ']).is_empty())
                .count()
        };
        check!(text_rows(&wide) == 2);
        check!(text_rows(&narrow) > 2);
        check!(
            narrow
                .lines()
                .all(|l| unicode_width::UnicodeWidthStr::width(l) <= 30)
        );
    }

    #[test]
    fn a_table_in_a_list_item_keeps_its_indent() {
        let out = render("1. item\n\n   | a | b |\n   |---|---|\n   | 1 | 2 |\n", 40);
        let rows: Vec<&str> = out.lines().filter(|l| l.contains('│')).collect();
        check!(!rows.is_empty());
        check!(rows.iter().all(|l| l.starts_with("   ")), "{out}");
    }

    #[test]
    fn a_table_in_a_quote_keeps_the_bar() {
        let out = render("> | a | b |\n> |---|---|\n> | 1 | 2 |\n", 40);
        check!(
            out.lines()
                .filter(|l| l.contains('│'))
                .all(|l| l.starts_with('>')),
            "{out}"
        );
    }

    #[test]
    fn html_line_breaks_become_line_breaks_in_cells() {
        let out = render("| a |\n|---|\n| x<br>y<br/>z |\n", 40);
        check!(out.contains("│ y"), "{out}");
    }

    #[test]
    fn escaped_pipes_stay_inside_their_cell() {
        let out = render("| a | b |\n|---|---|\n| `x \\| y` | z |\n", 40);
        check!(out.lines().filter(|l| l.contains('x')).count() == 1);
        check!(out.contains("x | y"), "{out}");
    }
}
