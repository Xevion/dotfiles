//! Transcript text goes to a terminal that interprets what it is given, so
//! escape sequences, tabs and stray control characters are neutralised before
//! any of it reaches a widget. ratatui silently drops control characters,
//! which glues the words around a tab together.

use unicode_width::UnicodeWidthChar as _;

const TAB_STOP: usize = 4;

/// Private-use characters that mark table placeholders in [`super::doc`].
pub const MARK_OPEN: char = '\u{E000}';
pub const MARK_CLOSE: char = '\u{E001}';

/// `text` with ANSI escape sequences removed, tabs expanded to spaces, line
/// endings normalised to `\n`, and every other control character dropped.
#[must_use]
pub fn clean(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut column = 0;
    let mut chars = text.chars().peekable();

    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => skip_escape(&mut chars),
            '\n' | '\u{2028}' | '\u{2029}' => {
                out.push('\n');
                column = 0;
            }
            '\t' => {
                let pad = TAB_STOP - column % TAB_STOP;
                out.extend(std::iter::repeat_n(' ', pad));
                column += pad;
            }
            MARK_OPEN | MARK_CLOSE => {}
            c if c.is_control() => {}
            c => {
                column += c.width().unwrap_or(0);
                out.push(c);
            }
        }
    }
    out
}

/// Consumes the rest of an escape sequence whose ESC was just read.
fn skip_escape(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    match chars.next() {
        // CSI: parameters, then one final byte in 0x40..=0x7e.
        Some('[') => {
            for c in chars.by_ref() {
                if ('\u{40}'..='\u{7e}').contains(&c) {
                    break;
                }
            }
        }
        // OSC and friends: up to BEL or the ESC \ terminator.
        Some(']' | 'P' | '_' | '^' | 'X') => {
            while let Some(c) = chars.next() {
                if c == '\u{7}' {
                    break;
                }
                if c == '\u{1b}' {
                    chars.next_if_eq(&'\\');
                    break;
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use assert2::check;

    #[test]
    fn strips_colour_and_cursor_sequences() {
        check!(clean("\u{1b}[1;31mred\u{1b}[0m ok\u{1b}[2K") == "red ok");
    }

    #[test]
    fn strips_osc_titles_and_hyperlinks() {
        check!(clean("a\u{1b}]0;title\u{7}b") == "ab");
        check!(clean("\u{1b}]8;;http://x\u{1b}\\link\u{1b}]8;;\u{1b}\\") == "link");
    }

    #[test]
    fn tabs_expand_to_the_next_stop() {
        check!(clean("a\tb") == "a   b");
        check!(clean("\tx") == "    x");
        check!(clean("abcd\te") == "abcd    e");
    }

    #[test]
    fn line_endings_normalise() {
        check!(clean("a\r\nb\rc\u{2028}d") == "a\nbc\nd");
    }

    #[test]
    fn other_control_characters_go() {
        check!(clean("a\u{7}b\u{0}c\u{8}d") == "abcd");
    }

    #[test]
    fn placeholder_marks_cannot_come_from_input() {
        check!(clean("a\u{E000}1\u{E001}b") == "a1b");
    }

    #[test]
    fn ordinary_text_is_untouched() {
        check!(clean("日本語 🚀 café\nline2") == "日本語 🚀 café\nline2");
    }
}
