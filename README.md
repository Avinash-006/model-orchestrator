# Model Orchestrator

A Claude Code mod that runs the main conversation (the **orchestrator**), its subagents (**workers**) and naming on Claude models you choose. For example: Opus plans and reviews, Sonnet does the implementation, Haiku writes session titles.

```
Orchestrator  Claude Opus      plans, decides, reviews
Worker        Claude Sonnet    every subagent the Agent tool starts
Naming        Claude Haiku     session titles
```

## Install

You need Claude Code 2.1.330 or later.

**In a Claude Code terminal session**, type at the prompt:

```
/plugin install model-orchestrator --marketplace Avinash-006/model-orchestrator
```

Answer `y` to add the marketplace, then pick the **user** scope with Enter.

**From a shell:**

```
claude plugin install model-orchestrator --marketplace Avinash-006/model-orchestrator
```

**In the Claude desktop app**, where `/plugin` isn't available: click **+** next to the prompt box, then **Plugins**, then **Add marketplace**, and enter `Avinash-006/model-orchestrator`. Then choose **Add plugin**.

Start a new session afterwards. You'll see a chip such as `Opus / Sonnet / Haiku` in the prompt footer, and the `/models` command.

## Use

- **Footer chip:** shows the orchestrator, worker and naming models. A `!` means that role isn't being routed right now. Click it to open the panel.
- **`/models`:** opens the panel, with a **Models** tab and a **Usage** tab. In the terminal, Tab and the arrow keys move, Enter picks and Esc closes.
- **`/models status`:** prints the current routing and the reason for each role.
- **`/models name <text>`:** suggests a title, file name, branch name and label.
- **`/models on`**, **`/models off`**, **`/models reset`:** turn orchestration on or off, or restore the defaults.
- **The `/model` menu:** picking Opus or Fable there makes it the orchestrator. Picking Sonnet or Haiku keeps the main conversation on your pick, and the mod stops rerouting it for that session.

## What it does

- **Orchestrator routing.** Each main-conversation request goes to the orchestrator model.
- **Worker routing.** Each subagent runs on the worker model. The panel lists the model each worker actually ran on. If a session or organization setting forces a subagent model, that setting wins and you're told.
- **Worker summaries.** Workers are asked to report back in at most 15 lines (Changes, Results, Errors, Open issues) and not to paste whole files, which keeps the orchestrator's context small.
- **Spawn limits.** Subagents can't start further subagents. At most 4 run at once (configurable). Two running workers can't edit the same file.
- **Delegation guidance.** The orchestrator gets one short system-prompt section telling it when to delegate. It stays the same between turns, so prompt caching keeps working.
- **Naming.** By default the naming model writes the session title from the first 300 characters of your first prompt, using at most 20 output tokens. Set naming mode to `local` for titles built without any model call.
- **Fallback.** Off by default. When on, a model that fails falls back down Fable → Opus → Sonnet → Haiku, but only to models you approved in the panel. You get a notice each time.
- **Usage tab.** Token counts reported by the provider, by role and by model family, plus delegations, worker states and Claude Code's own cost estimate (labelled as an estimate). Nothing leaves your machine.

## Billing protection

Every model can be picked for every role. Under the default **Subscription only** policy, Fable is blocked unless you confirm that it is included in your plan or available through direct promotional access. For the current session, use `/models fable included` or `/models fable promotional` only after checking your account. Promotional credits are not direct promotional access. Use `/models fable clear` if your access changes. The mod cannot automatically detect when a promotion ends.

For all models, these known signs of paid usage override access confirmations:
- the provider answered a request with a `billing_error`
- the session is billed per request (an API key or a cloud provider)
- one of your subscription usage windows is at 100%

The other policies are **Ask before paid usage**, which shows Claude Code's own question dialog first, and **Allow paid usage**, which routes within an optional spend limit checked against the cost estimate.

> Claude Code does not tell mods what your plan includes or whether usage credits are on. The Fable check is specific to Subscription only and is not a guarantee against charges if you confirm access incorrectly or if your promotion expires during the session. For other models, the mod does not infer eligibility from your plan.

## Configuration

These are rows in `/config`. The `/models` panel sets the same values.

| Setting | Values | Default |
| --- | --- | --- |
| Model preset | economy, balanced, advanced, max-quality, custom, standard | balanced |
| Orchestrator / Worker / Naming model | fable, opus, sonnet, haiku | opus / sonnet / haiku (applies with the custom preset) |
| Billing protection | subscription-only, ask, allow-paid | subscription-only |
| Execution strategy | conservative, balanced, aggressive, adaptive | balanced |
| Automatic fallback | on, off | off |
| Spend limit (USD, estimate) | 0 means none | 0 |
| Max parallel workers | 1 to 16 | 4 |
| Naming mode | model, local | model |
| Show model indicator | on, off | on |

The presets:

| Preset | Orchestrator | Worker | Naming |
| --- | --- | --- | --- |
| Economy | Opus | Haiku | Haiku |
| Balanced | Opus | Sonnet | Haiku |
| Advanced | Fable | Sonnet | Haiku |
| Maximum Quality | Fable | Opus | Sonnet |

**Standard Claude** turns orchestration off.

In the panel, **Save to → This project** stores an override for the current project only. Overrides are kept per account. The mod never stores credentials, and never stores your email address, only a one-way hash of it.

## Limits

- **The desktop app's model menu can't show the roles.** That menu is drawn by the app, and mods can't add, rename or hide its rows. The mod tries Claude Code's documented custom menu entry (`ANTHROPIC_CUSTOM_MODEL_OPTION`), but in testing the desktop menu didn't show it. The footer chip is the in-app way in.
- **Token savings haven't been measured.** No comparison against standard Claude Code has been run.
- **Tested:**
  - Tests in Claude Code's plugin test kit, covering routing, billing protection, fallback and the panel on the terminal and desktop surfaces
  - in the desktop app: the footer chip and the panel open and work
- **Not checked:** VS Code and mobile.

## Troubleshooting

- **A role shows `!`.** Run `/models status` to see why. Usually the provider returned a billing error or rate limit for that model (the mod tries it again after 30 minutes), the session is API-billed, or a usage window is at 100%.
- **Workers run on another model.** A setting that forces subagent models outranks mods. The **Workers** list in the panel shows what actually ran.
- **Nothing happens.** Make sure the preset isn't `standard`. Look for a dim line naming `model-orchestrator` in the transcript, or run `claude --debug`.

## Update and uninstall

```
claude plugin update model-orchestrator
claude plugin uninstall model-orchestrator
```

To turn it off without uninstalling, run `/models off`.

## Develop

```
claude plugin validate .
claude plugin test .
claude --plugin-dir .
```

The code is in `hooks/`. The rules it routes by are in `hooks/core/`, all plain functions:
- `models.ts`: models, roles and presets
- `entitlements.ts`: the billing guard
- `router.ts`: picking each role's model, with fallback
- `naming.ts`: local titles and names
- `usage.ts`: token counting

Elsewhere in `hooks/`:
- `engine.ts`: account and storage reads
- `register.tsx`: wiring to Claude Code's events
- `ui/views.tsx`: the chip, the band and the panel

Tests are in `tests/`.
