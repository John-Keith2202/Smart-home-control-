# See me: map words to commands

Edit [`main/voice.c`](main/voice.c) to choose what happens when you say a word
or phrase. Say **"Hey Nova"** first (or your configured wake word), then your
command within 6 seconds.

The mapping works like this:

```text
Spoken phrase → entry in s_commands[] → command ID → action in run_command()
```

## 1. Choose an existing action

These command IDs are already handled in `run_command()`:

| Command ID | Action |
|---|---|
| `CMD_LIGHTS_ON` | Turn the light on. |
| `CMD_LIGHTS_OFF` | Turn the light off. |
| `CMD_TOGGLE` | Flip the light's current state. |
| `CMD_GOOD_MORNING` | Turn the light on and show the morning animation. |
| `CMD_GOOD_NIGHT` | Turn the light off and show the night animation, then sleep. |
| `CMD_HELLO` | Show the greeting animation. |
| `CMD_LOVE` | Show the love animation. |
| `CMD_PARTY` | Show the party animation and play the party sound. |
| `CMD_MUTE` | Mute the buzzer. |
| `CMD_UNMUTE` | Unmute the buzzer. |
| `CMD_SLEEP` | Put the display to sleep. |
| `CMD_DIMMER` | Decrease display brightness. |
| `CMD_BRIGHTER` | Increase display brightness. |

## 2. Map an existing word to a different action

Every entry in `s_commands[]` has three parts:

```c
{ COMMAND_ID, "words you say", "pronunciation code" },
```

For example, to make **"hello" turn the light on**, find this existing entry:

```c
{ CMD_HELLO,      "hello",                  "hcLb" },
```

Change only its command ID:

```c
{ CMD_LIGHTS_ON,  "hello",                  "hcLb" },
```

After uploading, say **"Hey Nova"**, wait for the listening response, then say
**"hello"**. The light turns on. The other greeting, **"hi there"**, still uses
`CMD_HELLO` unless you change that entry too.

Several phrases can share one command ID. Keep each phrase mapped to one ID;
edit an existing entry instead of adding the same phrase under another action.

## 3. Add a new word or phrase

For a new phrase, generate its pronunciation code using the tool included in
this project. From the project folder, set up a separate Python environment:

```sh
python3 -m venv /tmp/voice-lights-g2p
source /tmp/voice-lights-g2p/bin/activate
python -m pip install g2p_en pandas
python managed_components/espressif__esp-sr/tool/multinet_g2p.py -t "let there be light"
```

These activation commands work in bash and zsh. In fish, use
`source /tmp/voice-lights-g2p/bin/activate.fish` instead.

Copy the pronunciation printed after **`out:`**, leaving out its trailing
semicolon. Preserve its spaces and letter case. Then add an entry inside
`s_commands[]`, before the closing `};`:

```c
{ CMD_LIGHTS_ON, "let there be light", "PHONEMES_FROM_TOOL" },
```

**Replace `PHONEMES_FROM_TOOL` with the generated pronunciation before building.**
The text and pronunciation must describe the same phrase; changing the text
alone does not teach the recognizer a new phrase. This project uses an English
command model, so use English phrases with this tool.

To make the phrase perform another existing action, replace `CMD_LIGHTS_ON`
with the ID from the table. No changes to `run_command()` are needed for an alias.

## 4. Create a new action if needed

For behavior that does not already have a command ID, make three changes in
`main/voice.c`. For example, **"hello lights"** could turn on the light and show
the greeting animation:

1. Add `CMD_HELLO_LIGHTS,` at the end of the command enum, after `CMD_BRIGHTER,`.
2. Generate the pronunciation for `"hello lights"` using the tool above, then
   add this entry to `s_commands[]`, replacing the placeholder:

   ```c
   { CMD_HELLO_LIGHTS, "hello lights", "PHONEMES_FROM_TOOL" },
   ```

3. Add this case inside the `switch (id)` in `run_command()`:

   ```c
   case CMD_HELLO_LIGHTS:
       light_set(true);
       display_post(UI_EVT_HELLO);
       buzzer_play(BUZZ_ACK);
       break;
   ```

## 5. Build, upload, and try it

Exit the Python environment if you activated it, then load ESP-IDF in your
terminal. For bash or zsh with the installation used in this project's README:

```sh
deactivate
source ~/esp/esp-idf/export.sh
idf.py -p /dev/ttyACM0 app-flash monitor
```

Run these commands from the project folder. Skip `deactivate` if you did not
activate the Python environment. For fish, use `export.fish` instead of
`export.sh`. Replace the ESP-IDF path and serial port if yours differ.

`app-flash` builds and uploads the changed application. Use `flash` instead for
a first upload or if you also changed speech models or the partition layout.
See the [README upload instructions](README.md#upload-from-kitty-or-another-terminal-linux)
for the full setup.

In the monitor, check that your phrase appears in the active speech commands
and that no `Rejected command:` message lists it. Say the wake word, then your
phrase, and look for a `Heard` log with the expected command ID. Press
**Ctrl + ]** to exit the monitor.

Changing a command mapping takes effect after rebuilding and uploading.
Changing the wake word is separate; see [Choosing the wake word](README.md#choosing-the-wake-word).
