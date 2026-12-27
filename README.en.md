# webgal-mcp

[简体中文](README.md) | [繁體中文](README.zh-TW.md) | **English** | [日本語](README.ja.md)

**A WebGAL creative assistant that lets your AI directly read scripts, spot missing images, edit dialogue, and organize assets.**

When making a visual novel, you normally have to keep WebGAL Terre open to write your script, copy text over to an AI for polishing, and paste it back by hand. With `webgal-mcp` installed, your AI can directly "see" your game project right on your computer:

- Read out written dialogue, measure sprite dimensions and audio durations, and find unused orphan assets
- Automatically check scenes for missing files, broken audio, mistyped flags, broken branches, dead ends, infinite loops, and undefined variables
- Turn a full story or article into a visual novel script (with isolated first-build and Live2D import), showing you a draft to review before applying anything
- Build an index for messy folders of images, sprites, and BGM, and search for assets by mood
- Sync your local Terre live preview to a saved scene/line and run automated local Chrome playthrough checks across branching routes, direct line jumps, BGM, and vocal cues

Everything works through three simple roles:

| Role | What it does |
| --- | --- |
| **Your AI Tool**<br>(Antigravity, Codex, or DeepSeek Harness) | Chats with you, understands what you want, and directs the assistant below. |
| **webgal-mcp (this tool)** | The bridge that lets your AI read and write your game project. It safely reads your game files, checks assets, and makes changes **only after you approve**. |
| **WebGAL Terre** | The creation engine you normally use to open, edit, preview, and export your game. |

---

## Before You Start: Just Prepare 2 Things

No coding knowledge or memorized commands needed. Just make sure you have these two things ready:

1. **A dedicated WebGAL test project to practice on**
   - If you haven't installed WebGAL Terre yet, you can [download Terre here](https://github.com/OpenWebGAL/WebGAL_Terre/releases).
   - Create a blank test project in Terre, write one opening line of dialogue, and save it.
   - **Safety tip**: Always use a **test project** for your first try—don't test directly on your hard-earned main game.
2. **An AI tool that supports automated actions**
   - Tested and supported: **Codex**, **DeepSeek Harness (`dsh`)**, and **Antigravity App / CLI** on Windows.
   - In theory, other AI tools can work too.

> Tip: Your computer will need Git and **Node.js 24** (plus **Python 3.10 or later** if you want to use the "Librarian" assistant to organize images and music). **Don't know how to install them? No problem**—the AI will check for you and walk you through it step by step below.

---

## Foolproof Setup: Let Your AI Install It for You (Recommended)

You don't need to type terminal commands or edit config files yourself. Just follow these 3 steps and let your AI handle it:

### Step 1: Copy and send this message to your AI

Open your AI tool (Antigravity, Codex, or DeepSeek Harness), start a new chat, and paste this entire message:

```text
Please automatically install and set up webgal-mcp for me. Explain everything in plain, everyday English and avoid heavy technical jargon.

Please complete these steps for me:
1. Check my computer's environment: see if Git and Node.js 24 are installed (and Python 3.10+ if I want to organize an asset library). If anything is missing, tell me the simplest way to install it and wait until I'm done.
2. Download and build the project: clone https://github.com/yuri77521/webgal-mcp-public.git, enter the folder, and run npm ci and npm run build.
3. Read the official setup guides in the repo: read docs/tool-reference.md first, then follow the guide for my current client (docs/antigravity-app.md for Antigravity, docs/deepseek-harness.md for DeepSeek Harness).
4. Ask me these questions in plain language (wait for my answers before writing the config):
   - Where is my WebGAL test project folder? (The folder containing the game/ directory)
   - Do I currently have WebGAL Terre open? (If yes, help me confirm Terre's local port and project folder name; if I just want to read files on disk first, we can skip Terre for now)
   - Would I like to install any optional assistants as well? (Creator: webgal-creator, Editor: webgal-editor, Librarian: webgal-librarian, Playback QA Tester: webgal-tester, plus optional staging guide webgal-staging / Live2D helper webgal-live2d)
5. Create the webgal-mcp.local.json config file for me and register webgal-mcp in my AI tool.
   - Safety rule: Set it up in "read-only mode" first (do NOT add --state-root yet) until we verify the connection works.
   - If I chose any optional assistants, copy their complete skills folders to the right location too.
6. Once everything is ready, let me know if I need to restart my AI app and how to run the first test.
```

### Step 2: Answer the AI's questions and restart your AI app

The AI will check your setup, download the tool, and ask where your test project folder is. Send it the folder path, and once it says setup is done, **close and reopen your AI app** so the new configuration takes effect.

### Step 3: Send one sentence to confirm it works

After restarting your AI app, send this message (if you gave your test project a different ID, replace `my-game` with yours):

```text
Use webgal-mcp's webgal_status to check my test project my-game. If the project files are readable, use scene_read to read the first line of dialogue in start.txt. If that file is missing, use scene_list to show me the available scenes. Report the actual MCP results and leave all files unchanged.
```

The **MCP connection is working** when `webgal_status` reports the project files are readable and `scene_read` returns the dialogue you saved in Terre.

> In its default **read-only mode**, `webgal-mcp` provides no tools that write files to disk (`preview_sync` only syncs the local Terre preview view without editing files). Other tools in your AI client, such as its terminal or file editor, have their own permissions.

### Ready to let the AI actually edit files later? (Enable Write Mode)

Once you're comfortable with read-only mode and want the AI to help edit scripts or import assets, just send this message to your AI:

```text
I'd like to enable "controlled write mode" for webgal-mcp now. Please follow docs/tool-reference.md (and the setup guide for my current client) to set up a separate backup/state folder outside all my game projects and asset folders, add --state-root to the launch config, and tell me how to restart and confirm that write mode is enabled.
```

<details>
<summary>Prefer to install manually or look up detailed troubleshooting docs? Click to expand</summary>

If you prefer running commands yourself:

```sh
git clone https://github.com/yuri77521/webgal-mcp-public.git
cd webgal-mcp-public
npm ci
npm run build
```

After creating your local configuration, run `node dist/cli.js doctor --config ./webgal-mcp.local.json` to check directories and Terre even if MCP cannot start. A missing project directory puts the connection in read-only mode. Fix the configuration and reconnect.

Run automated playthrough checks in local Chrome—including explicit branching paths (`--choices`), direct jump-to-line (`--scene --line [--vars]`, 512 KiB WS snapshot cap and WebGAL 4.6.7's ~500 ms fast-preview limit), multi-route batches (`--routes`), dialogue, speaker names, staging, BGM, vocal cues (`#currentVocal` `play` event + `media` request carry-over detection), and screenshots—with [WebGAL Tester](docs/tool-reference.md#本机播放验收).

Key capabilities at a glance (see [Tool Reference](docs/tool-reference.md)): `branch_analyze` (branching/endings/variable flow), `asset_inspect` (image dimensions, PNG alpha margins, audio duration), `asset_unused` / `replace_asset` / `delete_asset` (orphan cleanup & safe replacement), and `preview_sync` (WebGAL 4.6.7 live preview jump).

For full configuration formats, client setup guides, Live2D import rules, and troubleshooting (documentation is in Simplified Chinese):

- [Tool Reference & Manual Setup (Codex, Controlled Writes, Live2D)](docs/tool-reference.md)
- [Antigravity App / CLI Setup Guide (Windows)](docs/antigravity-app.md)
- [DeepSeek Harness (`dsh`) Setup Guide](docs/deepseek-harness.md)

</details>

---

## What You Can Ask Your AI to Do Next

Depending on which optional assistants you installed, you can just talk to your AI naturally:

### 1. Turn an article or story into a short visual novel (Creator)

> "Please use webgal-creator to adapt this story into a visual novel. Show me an editable script outline and dialogue draft first—once I'm happy with it, we'll pick backgrounds, character sprites, and music together."

When starting a brand-new project from scratch, you can also use the isolated first-build mode so your existing projects stay untouched. See [Creator Isolated First Build](docs/tool-reference.md#creator-隔离首版).

### 2. Revise dialogue, catch missing assets, and inspect media (Editor)

> "Find the second time Mio says 'I'm fine' in the train station scene, and draft a change to 'Stay with me a little longer'—leave all other lines untouched."

> "Scan the whole project for missing files, empty audio, and unused old assets, then measure the dimensions and non-transparent height ratios of my new character sprites."

After saving edits, you can also ask your AI to use `preview_sync` to jump your local Terre preview to that saved scene and line.

### 3. Organize a messy asset folder and search by mood (Librarian)

> "Please use webgal-librarian to index my asset folder without moving or renaming any of my existing folders. After that, find me a BGM track that fits 'saying goodbye at the train station after school'."

If you only want to organize images and audio, you can install Librarian on its own—and even define custom categories like avatars. See [Standalone Librarian Setup](docs/tool-reference.md#单独安装-librarian) and [Category Configuration](https://github.com/yuri77521/webgal-mcp-public/blob/main/skills/webgal-librarian/references/index-format.md).

### 4. Check branching stories and run automated playthrough QA (Branch Analysis + Tester)

> "Run branch_analyze across the whole project to check for unreachable scenes, dead ends, infinite loops, or misspelled variables."

> "Use webgal-tester in local Chrome with choices 1,2 to play through the preview, check dialogue, speaker names, staging, and BGM, and show me the screenshots and report."

### How webgal-mcp protects project files

`webgal-mcp` comes with a built-in "preview first, hand off before writing" safeguard:

1. **Read-only by default.** Without `--state-root`, `webgal-mcp` provides no write tools.
2. **Preview drafts first**: Even with write mode on, the AI always shows you a draft of the planned edits first.
3. **Save and close Terre before handoff**: To prevent overwriting unsaved work, you save and close the project's editor tabs in Terre first, then explicitly tell the AI it's safe to proceed.
4. **Final confirmation & automatic backups**: You give a separate approval for the final plan, and the tool automatically backs up original files to a separate state folder before touching anything.

---

## Beginner FAQ

- **Can I use this if I don't know how to code at all?**
  Yes. As long as you can use WebGAL Terre and chat with an AI, you can hand the entire installation and setup over to your AI using the foolproof guide above.
- **Do I need Python if I just want to read scripts and edit dialogue?**
  No. Python 3.10+ is only needed for using Librarian to index/search assets (or importing Live2D model bundles on Linux). Importing Live2D model bundles on Windows also requires PowerShell 7 installed in its standard location.
- **If the AI checks my project and finds no errors, is my game guaranteed to run cleanly?**
  Not necessarily. The tool can only check static files saved on disk (such as whether image files exist or basic script syntax). Before exporting or publishing, always open your game in WebGAL Terre and preview it yourself.

---

## Copyright & Licensing

### 1. Project License

- Starting with the official `v1.0.0` release, the covered original `webgal-mcp` code uses the **GNU Affero General Public License, version 3 or (at your option) any later version** (SPDX **AGPL-3.0-or-later**).
- Historical source snapshots before `v1.0.0` remain available under the **PolyForm Noncommercial 1.0.0** license supplied with them. See the [v1.0 license migration record](docs/license-migration.md).

The original webgal-mcp code in the v1.0.0 release is licensed under the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

### 2. Copyright & Usage Rules in Plain English

- **Copyright ownership**: Copyright in the original `webgal-mcp` code belongs to the project maintainer (`yuri77521`) and respective contributors.
- **You keep the copyright to your own games**: Using `webgal-mcp` to help create your visual novel does **not** make your game open-source or subject to the AGPL. Your scripts, original artwork, and audio remain yours under whatever terms you choose.
- **Can I use it for free or commercially?** You can use `v1.0.0` for commercial game development under the AGPL terms. Downloading and using the tool requires no CLA. For older versions, see the license included with that version.
- **Can I modify or redistribute this tool?** AGPL allows you to modify and share the tool. However, if you distribute copies (or modified versions), or run a modified version as a network service that others interact with remotely, you must keep copyright/license notices intact and provide corresponding source code where required. Please refer to the full text of [LICENSE](LICENSE) (especially Sections 4–6 and Section 13).
- **Want to contribute code or docs?** Starting with the official `v1.0.0` release, individual contributors follow the private email signing process for `webgal-mcp CLA 1.0`. It is based on Harmony HA-CLA-I and uses Option Five. Contributors retain copyright. The maintainer may relicense contributions included in the project, including under proprietary or commercial terms, and agrees to also offer each contribution under the license in effect for the project on its actual submission date. See the [contributing guide](CONTRIBUTING.md) and [CLA](CLA.md).

### 3. Third-Party Software, Libraries & Assets

- Neither this repository nor its packaged builds include the WebGAL / Terre software itself, nor any Live2D sample models (such as Haru or Mao) or Live2D Cubism runtimes. Users must obtain those separately under their own official terms.
- The WebGAL engine, Live2D models/runtimes, backgrounds, sprites, music, and fonts used in your game—as well as third-party open-source dependencies used by this tool (such as the MCP TypeScript SDK, `webgal-parser`, and `zod`)—are each governed by their respective owners' licenses. Always verify attribution and redistribution rights before sharing games, screenshots, or recordings containing third-party material.
- For the full list of third-party licenses and notices, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Disclaimer

Please read and understand the following before using `webgal-mcp`:

1. **Provided "AS IS" — No Warranty & Limitation of Liability**
   This tool is provided "AS IS," without warranty of any kind, express or implied, including but not limited to merchantability, fitness for a particular purpose, non-infringement, or error-free operation. To the maximum extent permitted by applicable law, the project maintainer and contributors shall not be liable for any direct, indirect, incidental, special, or consequential damages (including data loss, project corruption, delays, or lost profits) arising from the use of or inability to use this tool. See [LICENSE](LICENSE) Sections 15–16.
2. **AI Behavior & Backup Reminder**
   AI can misunderstand instructions, generate unexpected results, or propose unintended edits. Always try the tool on a **separate test project** first, and keep regular manual backups of your important projects. When write mode is enabled, always review drafts carefully and follow the workflow: save and close editor tabs in Terre → confirm the plan → verify changes after writing.
3. **Static Checks Are Not a Guarantee**
   Script validation, asset scanning, and import planning only inspect static files saved on your local disk; they cannot cover dynamic variables, external URLs, unsaved editor buffers, or runtime environment differences. Always preview and test your game directly in WebGAL Terre before exporting or publishing.
4. **Local Execution & Privacy Boundary**
   `webgal-mcp` runs locally on your computer and does not send telemetry or upload your project files to the project maintainer. However, any script text or project information you ask your AI to read will be sent to the AI client and underlying model provider you chose. Please review their privacy policies and avoid exposing sensitive personal data, secrets, or unauthorized files to the AI.
5. **Content Compliance & Rights Responsibility**
   You are solely responsible for the legality, compliance, and copyright/licensing clearance of any game content you create, modify, or export, as well as any text, images, audio, fonts, or Live2D models you import.
