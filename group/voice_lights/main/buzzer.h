#pragma once

typedef enum {
    BUZZ_WAKE,          // wake word recognised
    BUZZ_LIGHTS_ON,     // "lights on" recognised
    BUZZ_LIGHTS_OFF,    // "lights off" recognised
    BUZZ_NO_COMMAND,    // wake word heard but no command followed
    BUZZ_ACK,           // command understood (no light change)
    BUZZ_PARTY,
} buzz_t;

#include <stdbool.h>

void buzzer_start(void);
void buzzer_play(buzz_t sound);     // non-blocking
void buzzer_set_muted(bool muted);  // remembered across power cycles
