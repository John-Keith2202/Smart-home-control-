#pragma once

typedef enum {
    UI_EVT_WAKE,        // wake word heard -> excited face while listening
    UI_EVT_LIGHTS_ON,
    UI_EVT_LIGHTS_OFF,
    UI_EVT_NO_COMMAND,  // wake word heard but no command followed
    UI_EVT_ALREADY_ON,  // "lights on" while they already were
    UI_EVT_ALREADY_OFF,
    UI_EVT_GOOD_MORNING,
    UI_EVT_GOOD_NIGHT,  // lights off, then the face goes to sleep
    UI_EVT_HELLO,
    UI_EVT_LOVE,
    UI_EVT_PARTY,
    UI_EVT_MUTED,
    UI_EVT_UNMUTED,
    UI_EVT_SLEEP,       // face naps until the next wake word
    UI_EVT_DIMMER,      // display brightness down / up (remembered)
    UI_EVT_BRIGHTER,
} ui_event_t;

void display_start(void);
void display_post(ui_event_t evt);
