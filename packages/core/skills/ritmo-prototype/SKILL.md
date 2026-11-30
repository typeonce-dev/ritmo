---
name: ritmo-prototype
description: "Apply in place of the ritmo skill's checks while a game built on @typeonce/ritmo has a PROTOTYPE.md at its root, and to start one when the user asks to prototype, sketch, or try out a mechanic, or to find the fun. Gets a playable toy in front of the human fast: keeps Ritmo's shape, checks only that the build compiles and loads, and leaves whether it is fun to the human, who plays every round."
---

# Ritmo prototypes

A prototype finds the fun, fast; the question and the path to it can change at any time. The human plays every round and judges the fun.

## The mode

A `PROTOTYPE.md` at the game root puts the game in prototype mode: write it with the user when they ask for one, never to skip checks. It holds the question tested now, as what the player will do (a change of course rewrites it), and a line per round with the human's verdict in their words. When there is no question (the user knows what to build), follow the `ritmo` skill instead. Deleting the file is graduation: [`playbooks/graduate.md`](playbooks/graduate.md).

## Keep, and leave for graduation

- **The simulation is the game:** systems read player intents, drawing reads plain data, and the simulation imports no page code, so graduation is a refactor.
- **Variants live in one `tuning.ts`:** named settings (numbers or rules), switched with a key, compared in one play; one can switch off what the question is about.
- **Everything else waits:** tests, play scripts, invariants, fuzzing, schemas for saved state, lint gates, a file per system; transient components and resources (`Descriptor.TransientComponent<T>()`), and a resource for the game's phase, are fine, and graduation gives what a save must keep a schema. For a new project, follow steps 1 and 2 of `node_modules/@typeonce/ritmo/SETUP.md` and add `@typeonce/ritmo-browser`.

## The check

The type check passes, and the page, opened once, logs no console errors. Do not drive the page or take screenshots, the human is about to play it; in a round about looks, one screenshot to compare with their references. When the human reports a bug that reading the code does not explain, reproduce it headless with an invariant and `Fuzz.run` (the `@typeonce/ritmo-devtools` README).

To build, start from the whole game in the `BrowserTickSource` module header (`node_modules/@typeonce/ritmo-browser/src`); read other docs only when a compiler error points there.

## Finding the fun

- Start from the feeling the user wants and prototype where the fun lives, the smallest version first: a verb, the verb and the feedback that shows its effect; goals, the smallest goal; a story, characters, or a mystery, a small hand-written slice (on paper or in text if that is faster), not more mechanics; a place to explore, a small hand-built map with a landmark seen before it can be reached and something off the obvious path; a mood, the look and sound early. Otherwise draw shapes until the human brings a look; then follow it.
- Explore broadly. Read all the verdicts together: when they keep pointing the same way, or the core is in question, offer a change of course (the shape, the verb, the genre) as two or three options, each named by the choice it gives the player ("when do I cross?"), and build once the human picks. Tune numbers (double or halve, not 5%) only in a direction the human likes.
- What the human reports is a symptom: find the cause and fix that, building any fix they propose too.

## Each round

Reply briefly: the link, the direction being tried, what the check did not run, and any open question; the keys and the variant's name are on screen in the game. The human gives the verdict in their own words. Ask only when one answer would decide the next change. Never say it is fun: you have not played it. Log the round; a round the human did not play has no verdict.
