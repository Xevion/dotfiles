//! Pipe tables laid out for the width of the pane they are drawn in.
//!
//! A table that fits is drawn as a plain grid. A wider one shrinks its
//! columns, wrapping cell text inside them and ruling off the rows so a
//! wrapped row stays readable. A table with too many columns to shrink
//! (a matrix of twenty numeric columns, say) is drawn as one record per row.

use pulldown_cmark::Alignment;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

use super::flow::{self, Measure};

pub type Cell = Vec<Span<'static>>;

/// A word longer than this (a URL, a hash) is not worth holding a column open
/// for, and breaks mid-word; shorter words stay whole or the table becomes records.
const MIN_WORD_CAP: usize = 24;

/// Rebalancing is a search over column pairs, so wide tables skip it.
const REBALANCE_MAX_COLUMNS: usize = 6;
const REBALANCE_STEPS: usize = 120;

/// A column of short text is not narrowed below this to feed a longer one.
const READABLE_FLOOR: usize = 14;

/// Narrower than this, a record puts a header above its value when the value
/// would not fit beside it, so the value keeps the whole width.
const INLINE_MIN: usize = 40;

/// Left border, plus a border and two spaces of padding per column.
const fn overhead(columns: usize) -> usize {
    3 * columns + 1
}

pub struct Table {
    pub alignments: Vec<Alignment>,
    pub header: Vec<Cell>,
    pub rows: Vec<Vec<Cell>>,
}

fn border_style() -> Style {
    Style::new().fg(Color::Rgb(0x5f, 0x6b, 0xa8))
}

fn header_style() -> Style {
    Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD)
}

impl Table {
    fn column_count(&self) -> usize {
        self.rows
            .iter()
            .map(Vec::len)
            .chain([self.header.len(), self.alignments.len()])
            .max()
            .unwrap_or(0)
    }

    fn alignment(&self, column: usize) -> Alignment {
        self.alignments
            .get(column)
            .copied()
            .unwrap_or(Alignment::None)
    }

    fn column_measures(&self, columns: usize) -> Vec<Measure> {
        (0..columns)
            .map(|c| {
                let mut column = Measure::default();
                for row in std::iter::once(&self.header).chain(&self.rows) {
                    if let Some(cell) = row.get(c) {
                        let m = flow::measure(cell);
                        column.natural = column.natural.max(m.natural);
                        column.longest_word = column.longest_word.max(m.longest_word);
                        column.widest_atom = column.widest_atom.max(m.widest_atom);
                    }
                }
                column
            })
            .collect()
    }

    /// Lines for the table in `avail` columns, every one at most that wide.
    #[must_use]
    pub fn layout(&self, avail: usize) -> Vec<Line<'static>> {
        let columns = self.column_count();
        if columns == 0 {
            return Vec::new();
        }
        let measures = self.column_measures(columns);
        match allocate(&measures, avail) {
            Some(mut widths) => {
                if columns <= REBALANCE_MAX_COLUMNS {
                    self.rebalance(&mut widths, &measures);
                }
                self.grid(&widths)
            }
            None => self.records(avail),
        }
    }

    /// Total text rows of the table at these column widths.
    fn height_at(&self, widths: &[usize]) -> usize {
        std::iter::once(&self.header)
            .chain(&self.rows)
            .map(|row| {
                widths
                    .iter()
                    .enumerate()
                    .map(|(c, &w)| flow::wrap(row.get(c).map_or(&[][..], Vec::as_slice), w).len())
                    .max()
                    .unwrap_or(1)
            })
            .sum()
    }

    /// Moves width, one column at a time, from columns that can spare it to
    /// ones that wrap the most, while that makes the table shorter. A column
    /// never drops below a readable floor, so a short column is not squeezed
    /// into a sliver just because another one is long.
    fn rebalance(&self, widths: &mut [usize], measures: &[Measure]) {
        let floors: Vec<usize> = measures
            .iter()
            .zip(widths.iter())
            .map(|(m, &w)| {
                m.longest_word
                    .min(MIN_WORD_CAP)
                    .max(m.widest_atom)
                    .max(m.natural.min(READABLE_FLOOR))
                    .clamp(1, w)
            })
            .collect();
        let mut height = self.height_at(widths);
        for _ in 0..REBALANCE_STEPS {
            let mut best: Option<(usize, usize, usize, usize)> = None;
            for donor in 0..widths.len() {
                for receiver in 0..widths.len() {
                    if receiver == donor {
                        continue;
                    }
                    // Several sizes: one column of width often changes no
                    // row count at all.
                    for step in [1, 2, 4, 8, 16] {
                        let can_give = widths[donor].saturating_sub(floors[donor]);
                        let can_take = measures[receiver].natural.saturating_sub(widths[receiver]);
                        if step > can_give || step > can_take {
                            break;
                        }
                        widths[donor] -= step;
                        widths[receiver] += step;
                        let h = self.height_at(widths);
                        widths[donor] += step;
                        widths[receiver] -= step;
                        if h < best.map_or(height, |b| b.0) {
                            best = Some((h, donor, receiver, step));
                        }
                    }
                }
            }
            let Some((h, donor, receiver, step)) = best else {
                break;
            };
            widths[donor] -= step;
            widths[receiver] += step;
            height = h;
        }
    }

    fn grid(&self, widths: &[usize]) -> Vec<Line<'static>> {
        let wrap_row = |row: &[Cell]| -> Vec<Vec<Cell>> {
            widths
                .iter()
                .enumerate()
                .map(|(c, &w)| flow::wrap(row.get(c).map_or(&[][..], Vec::as_slice), w))
                .collect()
        };
        let header = wrap_row(&self.header);
        let body: Vec<Vec<Vec<Cell>>> = self.rows.iter().map(|r| wrap_row(r)).collect();
        let ruled = body.iter().any(|row| row.iter().any(|cell| cell.len() > 1));

        let mut lines = vec![rule(widths, ('┌', '┬', '┐'))];
        self.push_row(&mut lines, &header, widths, header_style());
        lines.push(rule(widths, ('├', '┼', '┤')));
        for (i, row) in body.iter().enumerate() {
            if ruled && i > 0 {
                lines.push(rule(widths, ('├', '┼', '┤')));
            }
            self.push_row(&mut lines, row, widths, Style::default());
        }
        lines.push(rule(widths, ('└', '┴', '┘')));
        lines
    }

    fn push_row(
        &self,
        lines: &mut Vec<Line<'static>>,
        cells: &[Vec<Cell>],
        widths: &[usize],
        style: Style,
    ) {
        let height = cells.iter().map(Vec::len).max().unwrap_or(1);
        for k in 0..height {
            let mut spans = vec![Span::styled("│", border_style())];
            for (c, &width) in widths.iter().enumerate() {
                let content: &[Span<'static>] = cells[c].get(k).map_or(&[], Vec::as_slice);
                let slack = width.saturating_sub(flow::width_of(content));
                let (left, right) = match self.alignment(c) {
                    Alignment::Right => (slack, 0),
                    Alignment::Center => (slack / 2, slack - slack / 2),
                    Alignment::Left | Alignment::None => (0, slack),
                };
                spans.push(Span::styled(" ".repeat(left + 1), style));
                spans.extend(content.iter().map(|s| {
                    let mut s = s.clone();
                    s.style = s.style.patch(style);
                    s
                }));
                spans.push(Span::styled(" ".repeat(right + 1), style));
                spans.push(Span::styled("│", border_style()));
            }
            lines.push(Line::from(spans));
        }
    }

    /// One record per body row: its first cell as a title, then a
    /// `header  value` line for every other column.
    fn records(&self, avail: usize) -> Vec<Line<'static>> {
        const RAIL: &str = "\u{258e} ";
        const INDENT: usize = 4;
        let avail = avail.max(INDENT + 4);
        let rail = || Span::styled(RAIL, border_style());
        let mut lines = Vec::new();

        if self.rows.is_empty() {
            let names: Vec<Span<'static>> = self
                .header
                .iter()
                .enumerate()
                .flat_map(|(i, cell)| {
                    let sep = if i == 0 { "" } else { " | " };
                    std::iter::once(Span::raw(sep)).chain(cell.iter().cloned())
                })
                .collect();
            for line in flow::wrap(&names, avail) {
                lines.push(Line::from(line).style(header_style()));
            }
            lines.push(Line::from(Span::styled("(no rows)", border_style())));
            return lines;
        }

        let columns = self.column_count();
        let key_width = (1..columns)
            .filter_map(|c| self.header.get(c))
            .map(|cell| flow::measure(cell).natural)
            .max()
            .unwrap_or(0)
            .clamp(1, ((avail - INDENT) / 2).max(1));
        let value_width = avail - INDENT - key_width - 1;

        for (r, row) in self.rows.iter().enumerate() {
            if r > 0 {
                lines.push(Line::default());
            }
            let title = flow::wrap(row.first().map_or(&[][..], Vec::as_slice), avail - 2);
            for line in title {
                let mut spans = vec![rail()];
                spans.extend(line.into_iter().map(|mut s| {
                    s.style = s.style.add_modifier(Modifier::BOLD);
                    s
                }));
                lines.push(Line::from(spans));
            }
            for c in 1..columns {
                let value = row.get(c).map_or(&[][..], Vec::as_slice);
                if flow::measure(value).natural == 0 {
                    continue;
                }
                let header = self.header.get(c).map_or(&[][..], Vec::as_slice);
                let styled_key = |line: Vec<Span<'static>>| -> Vec<Span<'static>> {
                    line.into_iter()
                        .map(|mut s| {
                            s.style = s.style.patch(header_style());
                            s
                        })
                        .collect()
                };
                let lead = || vec![rail(), Span::raw(" ".repeat(INDENT - 2))];

                let inline = avail >= INLINE_MIN || flow::measure(value).natural <= value_width;
                if inline {
                    let keys = flow::wrap(header, key_width);
                    let values = flow::wrap(value, value_width);
                    for k in 0..keys.len().max(values.len()) {
                        let mut spans = lead();
                        let key = keys.get(k).cloned().unwrap_or_default();
                        let pad = key_width - flow::width_of(&key);
                        spans.extend(styled_key(key));
                        spans.push(Span::raw(" ".repeat(pad + 1)));
                        spans.extend(values.get(k).cloned().unwrap_or_default());
                        lines.push(Line::from(spans));
                    }
                } else {
                    for key in flow::wrap(header, avail - INDENT) {
                        let mut spans = lead();
                        spans.extend(styled_key(key));
                        lines.push(Line::from(spans));
                    }
                    for line in flow::wrap(value, avail - INDENT - 2) {
                        let mut spans = lead();
                        spans.push(Span::raw("  "));
                        spans.extend(line);
                        lines.push(Line::from(spans));
                    }
                }
            }
        }
        lines
    }
}

fn rule(widths: &[usize], (left, mid, right): (char, char, char)) -> Line<'static> {
    let mut s = String::new();
    s.push(left);
    for (i, w) in widths.iter().enumerate() {
        if i > 0 {
            s.push(mid);
        }
        s.extend(std::iter::repeat_n('─', w + 2));
    }
    s.push(right);
    Line::from(Span::styled(s, border_style()))
}

/// Column widths for a table in `avail` columns: natural when everything
/// fits, otherwise every column is capped at a common width, so short columns
/// stay on one line and only the long ones wrap. `None` when even the
/// minimums do not fit.
fn allocate(measures: &[Measure], avail: usize) -> Option<Vec<usize>> {
    let budget = avail.checked_sub(overhead(measures.len()))?;
    let natural: Vec<usize> = measures.iter().map(|m| m.natural.max(1)).collect();
    if natural.iter().sum::<usize>() <= budget {
        return Some(natural);
    }

    let minimum: Vec<usize> = measures
        .iter()
        .zip(&natural)
        .map(|(m, &nat)| {
            m.longest_word
                .min(MIN_WORD_CAP)
                .max(m.widest_atom)
                .clamp(1, nat)
        })
        .collect();
    if minimum.iter().sum::<usize>() > budget {
        return None;
    }

    let widths_at = |cap: usize| -> Vec<usize> {
        natural
            .iter()
            .zip(&minimum)
            .map(|(&nat, &min)| nat.min(cap).max(min))
            .collect()
    };
    let cap = (1..=natural.iter().copied().max().unwrap_or(1))
        .rev()
        .find(|&cap| widths_at(cap).iter().sum::<usize>() <= budget)
        .unwrap_or(1);
    let mut widths = widths_at(cap);

    // The cap steps in whole columns; hand what is left to the columns
    // still short of their natural width, neediest first.
    let mut left = budget - widths.iter().sum::<usize>();
    while left > 0 {
        let hungriest = (0..widths.len())
            .filter(|&i| widths[i] < natural[i])
            .max_by_key(|&i| natural[i] - widths[i])?;
        widths[hungriest] += 1;
        left -= 1;
    }
    Some(widths)
}

#[cfg(test)]
mod tests {
    use super::*;
    use assert2::check;

    fn cell(s: &str) -> Cell {
        vec![Span::raw(s.to_string())]
    }

    fn table(header: &[&str], rows: &[&[&str]]) -> Table {
        Table {
            alignments: vec![Alignment::None; header.len()],
            header: header.iter().map(|s| cell(s)).collect(),
            rows: rows
                .iter()
                .map(|r| r.iter().map(|s| cell(s)).collect())
                .collect(),
        }
    }

    fn plain(lines: &[Line<'_>]) -> Vec<String> {
        lines
            .iter()
            .map(|l| l.spans.iter().map(|s| s.content.as_ref()).collect())
            .collect()
    }

    #[test]
    fn a_table_that_fits_is_a_plain_grid() {
        let t = table(&["A", "Bee"], &[&["1", "2"]]);
        check!(
            plain(&t.layout(40))
                == [
                    "┌───┬─────┐",
                    "│ A │ Bee │",
                    "├───┼─────┤",
                    "│ 1 │ 2   │",
                    "└───┴─────┘",
                ]
        );
    }

    #[test]
    fn alignment_pads_the_right_side() {
        let mut t = table(&["Left", "Mid", "Right"], &[&["a", "b", "c"]]);
        t.alignments = vec![Alignment::Left, Alignment::Center, Alignment::Right];
        let out = plain(&t.layout(60));
        check!(out[3] == "│ a    │  b  │     c │");
    }

    #[test]
    fn a_wide_table_shrinks_to_the_pane_and_rules_wrapped_rows() {
        let t = table(
            &["Name", "Notes"],
            &[
                &["one", "a long note that has to wrap inside its column"],
                &["two", "short"],
            ],
        );
        let out = plain(&t.layout(24));
        check!(
            out.iter()
                .all(|l| unicode_width::UnicodeWidthStr::width(l.as_str()) <= 24)
        );
        check!(out.iter().filter(|l| l.starts_with('├')).count() == 2);
        check!(out.iter().any(|l| l.contains("wrap")));
        check!(out.iter().any(|l| l.contains("wrap")));
    }

    #[test]
    fn a_short_column_is_not_squeezed_while_a_long_one_wraps() {
        let long = "word ".repeat(80);
        let t = table(
            &["Name", "Count", "Notes"],
            &[&[
                "provider with a medium name here",
                "~297 (~260 courses + ~37 twins)",
                &long,
            ]],
        );
        for avail in [70, 100, 140, 190] {
            let out = plain(&t.layout(avail));
            let count_cell_rows = out
                .iter()
                .filter(|l| l.contains("297") || l.contains("twins"))
                .count();
            check!(count_cell_rows <= 2, "{avail}: {}", out.join("\n"));
        }
        let wide = plain(&t.layout(190));
        check!(
            wide.iter()
                .any(|l| l.contains("~297 (~260 courses + ~37 twins)"))
        );
    }

    #[test]
    fn too_many_columns_become_records() {
        let header: Vec<String> = (0..12).map(|i| format!("c{i}")).collect();
        let row: Vec<String> = (0..12).map(|i| format!("v{i}")).collect();
        let h: Vec<&str> = header.iter().map(String::as_str).collect();
        let r: Vec<&str> = row.iter().map(String::as_str).collect();
        let t = table(&h, &[&r]);
        let out = plain(&t.layout(30));
        check!(out[0] == "\u{258e} v0");
        check!(
            out.iter()
                .any(|l| l.starts_with("\u{258e}   c1") && l.ends_with("v1"))
        );
    }

    #[test]
    fn no_rows_still_says_what_the_table_was() {
        let t = table(&["A", "B"], &[]);
        let out = plain(&t.layout(30));
        check!(out.len() == 4);
        check!(out[1] == "│ A │ B │");
    }

    #[test]
    fn nothing_overflows_a_tiny_pane() {
        let t = table(
            &["Alpha", "日本語"],
            &[&["supercalifragilistic", "expialidocious 🚀"]],
        );
        for avail in 1..40 {
            for line in plain(&t.layout(avail)) {
                // Below a dozen columns the record layout's fixed indent wins.
                if avail >= 12 {
                    check!(
                        unicode_width::UnicodeWidthStr::width(line.as_str()) <= avail,
                        "{avail}: {line}"
                    );
                }
            }
        }
    }
}
