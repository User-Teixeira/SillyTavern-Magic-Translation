# SillyTavern Magic Translation

A [SillyTavern](https://docs.sillytavern.app/) extension that provides real-time translation of chat messages using your configured Language Model APIs.

![settings](images/settings.png)

## Features

*   **Real-time Translation:** Translate chat messages using any configured LLM.
*   **Configurable API:** Uses SillyTavern's built-in [Connection Profiles](https://docs.sillytavern.app/usage/core-concepts/connection-profiles/).
*   **Customizable Prompts:** Create and manage multiple prompt presets to fine-tune translation results.
*   **Automatic Translation:** Automatically translate incoming responses, sent user messages, or both.
*   **Manual Translation:** On-demand translation via a button on each message or with slash commands.
*   **Optional Split Translation:** Translate response parts in parallel, replacing translated parts inside the message body while the main model is streaming. Disabled by default.
*   **Slash Commands:**
    *   `/magic-translate [message_id]`: Translates a specific message. Defaults to the last message.
    *   `/magic-translate-text <text>`: Translates any text you provide.

## Installation

Install via the SillyTavern extension installer:

```txt
https://github.com/User-Teixeira/SillyTavern-Magic-Translation
```

## How to Use

1.  **Configure a Connection Profile:**
    *   Go to the **API Settings** tab (the plug icon on the top bar).
    *   Set up a **Connection Profile** for the LLM you want to use for translation. This is the same as setting up a profile for a character to chat with.

2.  **Configure Translation Settings:**
    *   Go to the **Extensions** tab (the plug icon on the right sidebar) and find the **Magic Translation** settings panel.
    *   **Connection Profile:** Select the profile you configured in the previous step.
    *   **Target Language:** Choose the language you want messages translated into.
    *   **Auto Mode:** Select if you want automatic translation for incoming messages (`Responses`), sent user messages (`Inputs`), or `Both`. Leave as `None` for manual-only translation.

3.  **Translate Messages:**
    *   **Manual:** Click the **globe icon** on any chat message to translate it.
    *   **Automatic:** If Auto Mode is enabled, messages will be translated automatically based on your settings.
    *   **Slash Command:** Use `/magic-translate` or `/magic-translate-text` in the chat input.

## Settings Explained

*   **Connection Profile:** The LLM profile used for translation.
*   **Prompt Presets:** Manage different prompts for translation. You can create, rename, and delete presets. The `default` preset cannot be deleted.
*   **Prompt:** The instruction template sent to the LLM. Key placeholders:
    *   `{{prompt}}`: The text to be translated.
    *   `{{language}}`: The target language name (e.g., "Spanish").
    *   `{{chat}}`: An array of previous chat messages for context.
*   **Filter Code Block:** If your prompt instructs the LLM to wrap the translation in a code block, this option will automatically extract the text from it.
*   **Target Language:** The language to translate messages into.
*   **Auto Mode:**
    *   `None`: Manual translation only.
    *   `Responses`: Automatically translate messages from the character.
    *   `Inputs`: Automatically translate sent user messages when they are rendered.
    *   `Both`: Translate responses and sent user messages.

## Split translation (optional)

Enable **Split translation (including live streaming)** in the extension settings.
The default is **off**, which retains the existing whole-message translation path,
sent user-message translation, prompt regex filtering, connection profile preset parameters and stop button.
Saved profiles and prompts are not reset.

* **Target characters per part:** 2,000 by default (100–20,000). This is a target,
  not a hard limit: the extension waits for a completed boundary and keeps fenced
  code and HTML/XML elements together.
* **Split boundary:** line (default), paragraph or sentence. Text without a suitable
  boundary is held until a boundary arrives or generation ends.
* **Concurrent translation requests:** 2 by default (1–8).
* **Use previous context:** on by default, with a separate checkbox to disable all split
  references without losing the saved character limit. This affects split translation only.
* **Reference characters:** 1,000 by default (0–10,000); zero also disables references.
  For the first translated part, take the two messages immediately before the current
  message, filter them with the existing prompt regexes, concatenate their source text
  chronologically, and retain the final N characters. A short user message therefore
  leaves room for the preceding AI answer. Message separators count toward the text
  budget; speaker labels are small additional overhead. Only available messages are used.
  For later parts, use the preceding N source characters of the current message.
  This does not wait for any earlier translation result or add API requests.
  Custom prompts can place the reference with `{{previous_source}}`; otherwise it is
  prepended as reference-only text. The stock prompt already renders the bounded history
  for the first part, so that reference is not automatically inserted twice.
  In split mode, `{{chat}}` and historical `{{chat_N}}` placeholders expose only the
  bounded first-part history; they are empty for subsequent parts or when context is off.
  `{{prompt}}`, `{{message.mes}}`, and `{{chat_1}}` always contain only the current part.

For live translation, enable streaming on the **main chat connection** and select
automatic response translation (`Responses` or `Both`). Completed parts replace
their corresponding source spans inside the message body, even when a later part finishes first. Parts still being translated and
newly arriving text remain in the source language. The mixed display uses the
host formatting pipeline; no separate preview panel is added. After all parts
finish, the normal formatted translation is saved in `extra.display_text`; the original
`mes` is preserved for the model. Manual and non-streaming response translations
also use the split queue when this option is on. Translation of sent user messages
retains its existing single-request behavior.

**Composer translation has been removed:** there is no Magic Translate Input menu
button, selection/draft replacement, separate input prompt, or automatic translation
of impersonated text placed in the composer. Retired input-prompt settings are removed
during initialization. This does not remove translation of messages already sent to chat,
the `Inputs/Both` auto modes for those messages, or the general `/magic-translate-text`
command (which returns text and does not modify the composer).

**Streaming regex and structure handling (0.1.3):** a prompt regex no longer
pauses all translation. Ordinary text is dispatched at the configured boundary;
a structural boundary can also flush a shorter ordinary prefix so that an open
protected block does not hold back the text before it.

* Fenced/inline code, HTML comments, individual HTML/XML tags (including quoted
  attributes), and nested `{{...}}` macros are preserved verbatim without an API
  request. An HTML wrapper does not hold back the narrative inside it.
* Active AI-output prompt exclusion regexes with an empty replacement can also
  define a protected range when they have literal start/end markers around one
  lazy wildcard: for example `/<status>[\s\S]*?<\/status>/g` or
  `/\[status\][\s\S]*?\[\/status\]/gi`. A dot wildcard requires `s`.
  Case-insensitive markers and markers arriving across stream snapshots are supported.
* A recognized open range is buffered from its start until its end arrives;
  completed protected spans are kept in their original display positions. An
  unfinished protected tail at EOF is preserved without sending it for translation.
  Protected spans are also omitted from previous-source reference context.
* Prompt regexes run on each completed **translatable segment**, before that
  segment is sent to the API. Fully excluded segments are preserved without an
  API call. The original message and protected spans remain intact for display.
* Jobs track raw source spans. Finishing generation therefore does not compare
  a whole-message regex result against already-translated raw parts or translate
  those parts again. A genuine source-prefix rewrite cancels the affected job
  and starts from the new snapshot immediately, rather than waiting until EOF.
* This is segment-based behavior, not a promise of equivalence to running an
  arbitrary regex over a whole response. Lookarounds, anchors, captures, greedy
  patterns, macro-generated patterns, and other cross-segment dependencies are
  not automatically converted into protected ranges. Configure such rules around
  explicit start/end exclusions where needed. Older hosts without regex inspection
  still translate live with built-in structure protection; custom exclusions cannot
  be inferred on those hosts. Source placeholders (`prompt`, `message.mes`, `chat_1`)
  contain only the filtered current segment. Whole-message translation with split
  mode off retains its existing filtering behavior.

The translation stop button cancels all active and queued parts for that message.
Chat changes, swipe changes, message deletion and starting another main generation
cancel old split jobs; late responses cannot overwrite a different message/chat.
If a part fails, the original message is kept and no incomplete translation is
saved. A failed live job may be retried once when the final response arrives;
otherwise use the translate button to retry. If the main stream rewrites a part that
was already submitted, the live job is cancelled and translation restarts immediately
from the newest source snapshot. Such restarts, repeated prompts/context and model
reasoning can add API usage. Parallelism itself does not multiply the source text.

During the live display, only the active message body is observed to reapply the
preview after host streaming redraws. Cancellation or disabling removes that
observer, cancels pending animation frames and restores the stored message.
No partial translation is saved to chat history.

Development checks: `npm ci`, `npm test -- --runInBand`, `npx tsc --noEmit`,
and `npm run build`. Tests use a mocked SillyTavern host and make no paid API calls.
The extension manifest loads `dist/index.js` and `dist/style.css`, so rebuild these
files after changing TypeScript or SCSS.

## Troubleshooting

SillyTavern-specific compatibility checks, fixes and unverified environments are
documented in [the compatibility review](docs/compatibility-review.md).

*   **Extension not showing:** Make sure it's installed and enabled in the Extensions tab, then reload SillyTavern.
*   **Translation errors:**
    *   Verify your selected **Connection Profile** is working correctly.
    *   Check the prompt for any issues. Try restoring the default prompt.
    *   Some LLMs may refuse to translate if the content violates their safety policies.
