---
name: skill-builder
description: Use when the user wants to create, write, draft or improve a skill (a SKILL.md) for Synapse, turn a repeated task or prompt into a reusable skill, or fix a skill that does not trigger. Not for running an existing skill.
---

# Skill builder

A skill is one Markdown file, `SKILL.md`, that the assistant loads when a request matches it. The
user adds the finished file under **Skills → + → Upload**, or pastes its parts into **Write
instructions**. You cannot save skills yourself, so the result is always a file the user adds.

## 1. Find out what the skill is for

Take what you can from the request and earlier messages. Ask only for what is missing, in one
message, at most four short questions:

- What task should the skill do, and what does a good result look like?
- What will users type when they want it? Two or three real examples.
- What steps, rules, house style or sources must it follow?
- What should it produce: a reply, a table, a Word file, an email?

If the user says "just write it", make sensible choices and state them in one line.

## 2. Write the SKILL.md

```markdown
---
name: <kebab-case-name>
description: <What it does and when to use it, with the words users actually type. One or two sentences.>
---

# <Title>

## When to use
<The requests this covers, and what it does not cover.>

## Steps
1. <Concrete, imperative steps in order.>

## Output
<Exact format: headings, length, tone, file type.>

## Example
<One short request and the expected result.>
```

Rules:

- `name`: lowercase letters, digits and hyphens, at most 64 characters, starting with a letter or
  digit. It must not start with `anthropic-` or `claude-`, and must not be `help`, `clear`,
  `compact`, `model`, `exit`, `quit` or `settings`.
- `description`: at most 1024 characters. It decides when the skill is used, so name the task and
  the phrases that should trigger it, and say what it is not for. A vague description means the
  skill is never picked.
- Body: imperative voice ("Check the date", not "You should check"). Concrete steps, no filler,
  no explanation of what a skill is. Keep it under about 500 lines.
- Put no passwords, API keys or personal data in the skill.

## 3. Hand it over

1. Show the complete SKILL.md in one ```markdown code block.
2. If you can write files (code sandbox), also save it as `<name>.md` so the user can download it.
3. End with one line: "Add it under Skills → + → Upload, then try it with: <one example request>."

## Improving an existing skill

When the user pastes a SKILL.md or says a skill does not trigger:

- Not picked when it should be: rewrite the `description` with the user's own phrasings.
- Picked when it should not be: add what it is not for to the `description`.
- Wrong output: tighten the Steps and Output sections; add an example.

Return the whole revised file, not a diff, and say in one line what changed.
