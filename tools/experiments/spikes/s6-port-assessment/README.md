# S6: platform app port assessment

Static analysis only: no cluster, AWS or network access, and no code in this directory. The results are in `docs/platform-spikes/s6-port-assessment.md`.

To look at the rendered output the assessment read, run these from the repository root (read-only):

```bash
bun run render authentik
bun run render gatus
bun run render zot
bun run render apprise
bun run render victoria-metrics
bun run render otel-collector
```

`otel-collector` prints nothing: its Helm releases were removed in commit `56e50bd`.
