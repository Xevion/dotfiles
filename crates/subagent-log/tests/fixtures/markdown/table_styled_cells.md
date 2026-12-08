| Item | Detail |
|---|---|
| **bold** and *italic* | ~~struck~~ and `code` and [a link](https://example.com/a/very/long/url/that/is/not/shown/inline) together |
| **PR #961** (author, base ~ffe310e, needs rebase) [PR](https://github.com/example/repo/pull/961) | I read the diff. Compute form writes vertices, indices and per-primitive records to raw UAVs `u0`-`u2`, group g at index offset `g*max_vertices`. A generated VS pulls via `t0`-`t2`. Draw is `DrawIndexedInstanced(3*max_prims*groups)` with R32 indices. |
