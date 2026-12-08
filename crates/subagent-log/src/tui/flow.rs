//! Word wrapping for styled text, measured the way the terminal draws it:
//! per grapheme cluster, so a family emoji is two columns, not eight.

use ratatui::style::Style;
use ratatui::text::Span;
use unicode_segmentation::UnicodeSegmentation as _;
use unicode_width::UnicodeWidthStr as _;

/// Forced line break inside a run of spans.
pub const BREAK: &str = "\n";

#[derive(Clone)]
struct Atom {
    text: String,
    style: Style,
    width: usize,
}

impl Atom {
    fn is_break(&self) -> bool {
        self.text == BREAK
    }

    fn is_space(&self) -> bool {
        !self.is_break() && self.text.chars().all(char::is_whitespace)
    }
}

fn atoms(spans: &[Span<'_>]) -> Vec<Atom> {
    spans
        .iter()
        .flat_map(|span| {
            span.content.graphemes(true).map(|g| Atom {
                text: g.to_string(),
                style: span.style,
                width: g.width(),
            })
        })
        .collect()
}

fn merge(atoms: Vec<Atom>) -> Vec<Span<'static>> {
    let mut spans: Vec<Span<'static>> = Vec::new();
    for atom in atoms {
        match spans.last_mut() {
            Some(last) if last.style == atom.style => last.content.to_mut().push_str(&atom.text),
            _ => spans.push(Span::styled(atom.text, atom.style)),
        }
    }
    spans
}

#[derive(Clone, Copy, Default)]
pub struct Measure {
    /// Width with no wrapping at all.
    pub natural: usize,
    pub longest_word: usize,
    pub widest_atom: usize,
}

#[must_use]
pub fn measure(spans: &[Span<'_>]) -> Measure {
    let all = atoms(spans);
    let mut m = Measure::default();
    for paragraph in all.split(Atom::is_break) {
        let mut line = 0;
        let words = paragraph.split(Atom::is_space).filter(|w| !w.is_empty());
        for (i, word) in words.enumerate() {
            let width: usize = word.iter().map(|a| a.width).sum();
            m.longest_word = m.longest_word.max(width);
            line += width + usize::from(i > 0);
        }
        m.natural = m.natural.max(line);
    }
    m.widest_atom = all.iter().map(|a| a.width).max().unwrap_or(0);
    m
}

/// Breaks `spans` into lines of at most `width` columns, at spaces where
/// possible and inside a word only when the word alone is wider than a line.
/// Runs of spaces collapse to one; every [`BREAK`] starts a new line.
#[must_use]
pub fn wrap(spans: &[Span<'_>], width: usize) -> Vec<Vec<Span<'static>>> {
    let width = width.max(1);
    let all = atoms(spans);
    let mut lines: Vec<Vec<Atom>> = Vec::new();

    for paragraph in all.split(Atom::is_break) {
        let mut current: Vec<Atom> = Vec::new();
        let mut used = 0;
        for word in paragraph.split(Atom::is_space).filter(|w| !w.is_empty()) {
            let word_width: usize = word.iter().map(|a| a.width).sum();
            if let Some(last) = current.last() {
                if used + 1 + word_width <= width {
                    current.push(Atom {
                        text: " ".to_string(),
                        style: last.style,
                        width: 1,
                    });
                    used += 1;
                } else {
                    lines.push(std::mem::take(&mut current));
                    used = 0;
                }
            }
            for atom in word {
                if used + atom.width > width && !current.is_empty() {
                    lines.push(std::mem::take(&mut current));
                    used = 0;
                }
                used += atom.width;
                current.push(atom.clone());
            }
        }
        lines.push(current);
    }

    lines.into_iter().map(merge).collect()
}

/// Cuts `spans` into rows of at most `width` columns wherever they fall,
/// keeping every space.
#[must_use]
pub fn split_hard(spans: &[Span<'_>], width: usize) -> Vec<Vec<Span<'static>>> {
    let width = width.max(1);
    let mut rows: Vec<Vec<Atom>> = vec![Vec::new()];
    let mut used = 0;
    for atom in atoms(spans) {
        if used + atom.width > width && used > 0 {
            rows.push(Vec::new());
            used = 0;
        }
        used += atom.width;
        if let Some(row) = rows.last_mut() {
            row.push(atom);
        }
    }
    rows.into_iter().map(merge).collect()
}

#[must_use]
pub fn width_of(spans: &[Span<'_>]) -> usize {
    spans.iter().map(|s| s.content.width()).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use assert2::check;

    fn text(lines: &[Vec<Span<'static>>]) -> Vec<String> {
        lines
            .iter()
            .map(|l| l.iter().map(|s| s.content.as_ref()).collect())
            .collect()
    }

    fn wrapped(s: &str, width: usize) -> Vec<String> {
        text(&wrap(&[Span::raw(s.to_string())], width))
    }

    #[test]
    fn breaks_at_spaces() {
        check!(wrapped("aaa bbb ccc", 7) == ["aaa bbb", "ccc"]);
    }

    #[test]
    fn splits_a_word_wider_than_the_line() {
        check!(wrapped("abcdefghij", 4) == ["abcd", "efgh", "ij"]);
    }

    #[test]
    fn a_long_word_after_text_starts_its_own_line() {
        check!(wrapped("ab abcdefgh", 4) == ["ab", "abcd", "efgh"]);
    }

    #[test]
    fn spaces_collapse_and_edges_trim() {
        check!(wrapped("  a   b  ", 10) == ["a b"]);
    }

    #[test]
    fn forced_breaks_are_kept() {
        check!(wrapped("a\nb\n\nc", 10) == ["a", "b", "", "c"]);
    }

    #[test]
    fn empty_text_is_one_empty_line() {
        check!(wrapped("", 5) == [""]);
    }

    #[test]
    fn wide_characters_count_two_columns() {
        check!(wrapped("日本語日本語", 6) == ["日本語", "日本語"]);
        check!(wrapped("日本語", 5) == ["日本", "語"]);
    }

    #[test]
    fn a_family_emoji_is_one_two_column_cluster() {
        check!(measure(&[Span::raw("👨‍👩‍👧‍👦")]).natural == 2);
    }

    #[test]
    fn style_survives_wrapping() {
        let bold = Style::new().bold();
        let lines = wrap(&[Span::styled("aaa bbb", bold)], 3);
        check!(lines.len() == 2);
        check!(lines[0][0].style == bold);
        check!(lines[1][0].style == bold);
    }

    #[test]
    fn measure_reports_natural_word_and_atom_widths() {
        let m = measure(&[Span::raw("ab cdef\n日")]);
        check!(m.natural == 7);
        check!(m.longest_word == 4);
        check!(m.widest_atom == 2);
    }
}
