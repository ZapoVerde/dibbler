# Dibbler

**Bring your interfaces. Drive them in conversation.**

Dibbler is a self-hosted, multi-user place to bring the interfaces you already use — GitHub,
Notion, your calendar, WhatsApp, recipes, receipts, and other single-purpose sites and tools.
Instead of going to each one yourself, you describe what you want in one conversation and the
agent drives them for you. They all share one PostgreSQL database, so the agent can connect
what happens across them. It runs on your hardware, with the model you choose.

## What it does

- **Receipts** — send a photo; the agent reads the line items, checks the total, and records the
  purchase against the shop and the person on your timeline.
- **GitHub and Notion** — ask for issues and lists from either, in the same conversation as your
  calendar.
- **Meal plans and shopping lists** — turn a week's plan into a shopping list; garlic cloves and
  garlic bulbs are the same purchase, red and spring onions are not.
- **Recipes** — import from a URL, scale or edit a recipe in conversation; earlier versions are
  kept.
- **WhatsApp history** — import and search it; media stays on the phone.
- **Timers and routines** — focus countdowns, one-off or recurring reminders, and scheduled
  routines that wake the agent to do a task in a chat.

## A Saturday night

You sit down to plan meals for the week. The agent checks your calendar and tells you who will
be at dinner each night, for one night, three people, with one maybe late from soccer training.
It remembers that you want vegetarian food, and that your wife is lactose intolerant when she is
there, and shapes the plan around who is actually coming.

It proposes pesto pasta; you push back because you had it last week. The agent looks online,
finds a sundried tomato one-pot pasta, and suggests that instead. When you agree, it downloads
the recipe, scales it to the right number of people, fills in the meal plan, and builds the
shopping list. At the shops you tick items off, then photograph the receipt; the agent itemises
it, so later you can see what each meal actually cost.

## One database, one agent

There is no separate integration silo for every app. The interfaces write into one schema,
and the agent's tools share it — so a receipt feeds the timeline, the timeline is about a
person, and that person is on the calendar.

## Your data, your model

The more useful an assistant becomes, the more it knows about your life, and conversations can
become personal surprisingly quickly. I love talking to AI, but I'm not comfortable handing
over my most personal thoughts to an entity driven to profit from it.

You shouldn't have to give up control of your personal history to have an assistant that
remembers you.

Dibbler keeps your conversations and accumulated knowledge on your own infrastructure, separate
from the model doing the reasoning. Use a local model or a zero-data-retention provider, change
models whenever you like, and keep what you've built up over time. It's your data, and you decide
what happens to it.

## Multi-user

Dibbler is built for groups, not just individuals. One technically capable person can set up an
instance and use coding agents such as Claude Code to develop packages for a household, school
club or small business. Building packages takes real development work, but using them doesn't.
One person sets it up and maintains it; everyone else in the circle just uses it. Members
interact with the resulting system through its interfaces and the agent, with their data kept
separate unless explicitly shared.

The unit is a **member**. Privacy is enforced by default, not left to the agent's judgement.
Every content table uses Row-Level Security with `FORCE ROW LEVEL SECURITY`, so member data
stays isolated across applications and agent tools — casual or accidental access to another
member's content is blocked, even for application admins. Sharing is explicit and per-object.
Infrastructure administrators can ultimately bypass these protections, but doing so requires
deliberate intervention outside normal application operations. Details:
[docs/multi-user.md](docs/multi-user.md).

## Packages

Each capability is a package. Notes, lists, calendar, documents and the knowledge layer are
always present; the rest — recipes, GitHub, Notion, WhatsApp — can be switched off in Settings,
and purging a package drops its tables. Packages can also live outside the repository and load
as drop-ins ([docs/external-plugins.md](docs/external-plugins.md)).

## What it isn't

Not hosted, not multi-tenant SaaS, not tied to one model provider, and not finished
([docs/feature-gap-analysis.md](docs/feature-gap-analysis.md)).

## Getting started

- [docs/quickstart.md](docs/quickstart.md) — local compose stack via `scripts/quickstart.sh`
- [docs/install.md](docs/install.md) — install and first login
- [docs/development.md](docs/development.md) — the local dev loop
- [docs/capabilities.md](docs/capabilities.md) — full capability inventory
- [docs/spec.md](docs/spec.md) — architecture
- [docs/principles.md](docs/principles.md) — design intent, read first if you're touching code
- [SECURITY.md](SECURITY.md) — what it guarantees and what it doesn't

## Licence

AGPL-3.0-only. See [LICENSE](LICENSE).

---

*Named after the dibbler — a small, speckled Western Australian marsupial that forages at night.*
