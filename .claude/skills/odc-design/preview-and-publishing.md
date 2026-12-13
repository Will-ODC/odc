# Previewing and publishing designs

## Publishing a design as an Artifact

For review, a walk-through, or anything the operator will look at rather than
open locally, publish it as an Artifact.

- Load the `artifact-design` skill first — it governs the design pass; this
  skill only says what content is allowed. `artifact-design` depends on the
  operator's installation and may be missing.
- Self-contained: inline the CSS and any script, embed assets. Google Fonts is
  the one external host that loads, which is how Inter gets in.
- Theme-aware unless the design deliberately commits to one look, in which
  case say so rather than half-adapting.
- Use fake data only, per [mockup authoring](SKILL.md#authoring-a-mockup), and label it as illustrative on the page.
- A published Artifact is a view of the deck, never the deck itself; the design
  of record stays in `docs/mockups/`.

## Showing work locally

`preview_start` depends on the operator's installation and may be missing.

Open a mockup in the browser pane with `preview_start` and a `url`, or serve
the deck from the repo or worktree root and hand the operator the URL:

```
python3 -m http.server 8123 --bind 127.0.0.1
# then http://127.0.0.1:8123/docs/mockups/pulse-screens/
```

Iterate **one screen at a time** with feedback between screens.
