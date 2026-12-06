#pragma once

// Small key/value store in flash (NVS), so settings survive a power cycle.
void settings_init(void);
int settings_get(const char *key, int default_value);
void settings_set(const char *key, int value);
