# SillyTavern Magic Translation

A small, profile-based message translator with live, ordered split translation.
Install `https://github.com/User-Teixeira/SillyTavern-Magic-Translation` through
SillyTavern's extension installer.

## Setup

Choose a Connection Profile with an API and preset, write one translation prompt,
and select automatic responses, sent user messages, both, or manual-only mode.
The globe button on a message translates it; clicking during a request stops that
message's translation. Clicking an existing translation shows its original.
Editing a translated message saves the edited source while keeping its existing
translation visible. Use the globe button to show the edited source; edit completion
does not request a new translation.
Composer/input-box translation and slash commands are not included.

There is one translation engine for manual, streaming, non-streaming, short and
long messages. Short messages naturally use one part. The character target,
line/paragraph/sentence boundary and concurrent request limit control splitting.
For translation during generation, enable streaming on the main chat connection
and automatic response translation.

While a part is waiting for translation, a small right-aligned
`ˋ°•*⁀➷ 📨 1/…` indicator marks its end inside the message body. The denominator
becomes the total part count when the source finishes (for example, `1/3`). Each
indicator disappears when its part is translated. Completion, stopping, errors
and disabling the extension clear the indicators. They exist only in the preview
DOM and are never added to model requests, source text or saved translations.

## One prompt, two slots

* `{{prompt}}`: the current source part.
* `{{previous_source}}`: reference-only source context.

Set the language directly in the prompt, for example `Translate CURRENT TEXT into
Korean`. The same prompt is used for responses and sent user messages; a prompt
can describe a bidirectional language rule if needed. There is no Target Language
setting, language macro, prompt-preset manager, Handlebars, or native-macro evaluation.
Other template expressions remain ordinary text and are not executed. Inserted
source text is never interpreted again as a template.

If previous context is enabled, the first translated part references the tail of
the two preceding messages combined in chronological order; later parts reference
preceding source in the current response. The configured character limit applies
to the combined reference text. Unchecking the context box, or setting its length
to zero, omits both references. A custom prompt without a previous-source slot
receives a reference-only prefix automatically when context is available.

## Tagged source, references and fixed parts

Literal HTML/XML-style tag blocks, standalone/void tags and HTML comments are
included in current-source translation requests, but excluded from previous-source
references. For example, `<status>Feeling happy</status>` is sent intact for
translation, while the entire block is omitted from references for later parts
and future messages. Blocks are removed before applying the reference character
limit, so a long block cannot leak its tail into context.

Nested tags, quoted attributes, self-closing tags and partial opening tags are
supported. An open block waits locally while preceding ordinary text can be
translated; an unfinished block is sent when the source ends. A response entirely
wrapped in a tag block is also sent for translation. The default prompt asks the
model to keep tag names and attributes while translating their text; existing
custom prompts remain unchanged. Code fences, inline code and `{{...}}` expressions
have no additional protection outside a tag block.

The extension does not import, inspect, apply or infer SillyTavern regex rules, and
does not call Deslopper. Other extensions and ST's normal display pipeline still
operate independently.

Submitted parts stay fixed. A live job finishes from its last received stream
snapshot, not from a later edited/cleaned saved message. Source changes do not
trigger comparison, automatic retranslation or cancellation. There is no automatic
retry after an API failure; use the message button to retry explicitly. Both AI
and user source messages are retained in `mes`, while translations are saved in
`extra.display_text` and the active swipe. Both manual and automatic user-message
translation change only the display; model requests and saved source retain the
original user text. Changing chats, deleting messages, switching swipes, disabling
the extension or pressing Stop still cancels owned work so results cannot land in
another message.

## Updating from 0.1.x

The selected old prompt preset becomes the single prompt. Legacy `{{language}}`
slots are replaced once with the old selected language name; `{{message.mes}}` and
`{{chat_1}}` become `{{prompt}}`. The stock preset's generated history loop is removed
because the engine now provides previous-source context. Old language selectors,
preset collections, composer settings and the split-mode toggle are discarded.
Custom advanced expressions are not evaluated; simplify those directly in the prompt.

## Development

`npm ci`, `npm test -- --runInBand`, `npx tsc --noEmit`, and `npm run build`.
There are no runtime npm dependencies. The manifest loads the compiled files in
`dist/`, so changes must include rebuilt assets. Tests use a local/mock provider
and do not call a paid model. See [verification](docs/compatibility-review.md).
