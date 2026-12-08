| Pattern | Hits | Guard forms |
|---|---|---|
| `sudo apt:*` (ask) | 0 | The guard `SUDO` rule already blocks every sudo without `-n`, and `sudo -n apt` fails safe. |
| `a \| b` | 2 | A literal pipe inside a cell, written with a backslash. |
| `cat x \| head -n 5` | 14 | Piping into `head` to peek at output. |
| `rg -n "foo\|bar"` | 3 | Alternation in a regex. |
