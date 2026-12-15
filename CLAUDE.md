# Git rules

- Commits are authored only by Alon Baron <alonbaron123@gmail.com>.
- No AI attribution of any kind: no Co-Authored-By trailer, no "Generated with" line.
- Merge with merge commits only: `gh pr merge <N> --merge`. Never squash or rebase.
- Never push to main. Work on a feature branch and open a PR.
- No tags or releases without Alon's approval.
- One logical change per PR.
- Run only the relevant tests locally; CI is the gate.
