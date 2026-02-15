---
name: build-site
description: Build a website from an idea using v0.dev AI code generation, deploy to GitHub and Vercel, and return the live URL. Use this whenever someone asks you to build, create, or make a website, landing page, app, or any web project.
---

# Build Site Skill

When invoked, run this exact command:

```
source /root/.openclaw/workspace/.env && node /root/.openclaw/workspace/scripts/idea-to-site.js "PROJECT_NAME" "FULL_DESCRIPTION"
```

Replace PROJECT_NAME with a short kebab-case name (e.g., "xrp-nyc", "portfolio-site").
Replace FULL_DESCRIPTION with the user request plus helpful design details.

The script handles everything automatically:
- Creates project on v0.dev
- v0.dev AI generates beautiful production code
- Downloads and pushes to GitHub (DivineAlways org)
- Deploys to Vercel
- Removes SSO protection so site is public

After the script completes, report the Site URL, GitHub URL, and v0 Editor URL to the user.

Do NOT write any code yourself. The script does all the work.
