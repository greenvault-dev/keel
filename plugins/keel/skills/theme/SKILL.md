---
name: theme
description: "Create, refine or migrate a Keel theme, derive a palette from a colour, or verify a Theme Studio export in an app. For ordinary component selection use keel:ui."
---

# Create a Keel theme

Read the project's design brief, existing themes, registry and adoption record. Use [Keel discovery](../use/SKILL.md) to check the installed theme, tokens, renderer and theme-studio packages. Look for an existing theme owner before creating a document. Keep application policy and branding there.

## Make the first draft

Translate the brief into a starting colour, a surface treatment, a type hierarchy and a few representative interactions. Keep quiet page and card backgrounds close in tone. Reserve stronger separation for actions, focus, text and distinctions in data. Start with one coherent candidate unless the user wants alternatives.

Check `keel-studio --version` against the installed `@keel-kit/theme-studio` and use `keel-studio --help` for supported options. For example, from a project with Theme Studio and its peers installed, create a new draft in an unused path.

```sh
node_modules/.bin/keel-studio generate harbour --from sea-glass --seed '#007e75' --accent muted --ground warm --chart split --out themes/harbour.json
node_modules/.bin/keel-studio check themes/harbour.json
node_modules/.bin/keel-studio open themes/harbour.json
```

For changes to an existing theme, work from a copy with the same filename and ID. Preserve unrelated choices, including the app's recipes and overrides. Use the installed schema and generator for that version. If the CLI is unavailable, inspect the installed `@keel-kit/theme` exports and examples. Avoid reimplementing palette maths or fabricating fields. If only a design suggestion was requested, leave the project untouched.

## Check the result in context

Use the app's actual frames or trusted registry when available. Compare the saved and working themes with representative copy in both modes and forms. Check nested corners and reading size. On a busy backdrop, inspect the popover and both sheet positions. Honour reduced transparency and motion. For a chart, check crossing lines with colour removed. Use markers or dash patterns to retain identity.

Read check failures by role, mode and form. Fix the responsible choice and rerun. Passing token checks alone cannot tell you whether the result suits the application. Open the exported document through the application's normal theme loader and compare it to the preview. Report which views and devices you actually checked.

Hand off the validated theme JSON and a brief explanation of choices and limitations. Keep editor state in a Studio project when further iteration is intended. Use [Keel UI](../ui/SKILL.md) for missing primitive behaviour.
