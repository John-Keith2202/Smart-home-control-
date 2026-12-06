#include "display.h"

#include <stdbool.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "board_config.h"
#include "light.h"
#include "max7219.h"
#include "settings.h"
#include "faces.h"

// One frame of a canned animation. lvl: NORMAL = idle brightness, LVL(n) = brightness n (0..15).
typedef struct {
    const uint8_t *frame;
    uint16_t ms;
    uint8_t lvl;
} step_t;

#define NORMAL      0
#define LVL(n)      ((n) + 1)
#define COUNT(a)    (sizeof(a) / sizeof(a[0]))
#define PLAY(steps) play(steps, COUNT(steps))

static QueueHandle_t s_queue;
static ui_event_t s_pending;        // event that interrupted the running animation
static bool s_has_pending;
static uint8_t s_base_lvl = MATRIX_BRIGHTNESS;  // idle brightness, dimmer while the lights are off
static int s_bright_adj;                         // "dim/brighten the display" offset, remembered in flash
static bool s_dozing;
static bool s_nap_requested;                     // "good night" / "go to sleep": nap right after the reaction

static int64_t now_ms(void)
{
    return esp_timer_get_time() / 1000;
}

static uint32_t rand_between(uint32_t lo, uint32_t hi)
{
    return lo + esp_random() % (hi - lo + 1);
}

static uint8_t idle_level(void)
{
    int lvl = (light_is_on() ? MATRIX_BRIGHTNESS : NIGHT_BRIGHTNESS) + s_bright_adj;
    return lvl < 0 ? 0 : lvl > 15 ? 15 : lvl;
}

// Random index in [0, n) that differs from the previous pick, so reactions don't repeat back-to-back.
static int pick(int n, int *last)
{
    int i;
    do {
        i = esp_random() % n;
    } while (n > 1 && i == *last);
    *last = i;
    return i;
}

// Waits `ms`, but returns true early as soon as a new event arrives.
static bool wait(uint32_t ms)
{
    if (!s_has_pending && xQueueReceive(s_queue, &s_pending, pdMS_TO_TICKS(ms)) == pdTRUE) {
        s_has_pending = true;
    }
    return s_has_pending;
}

static bool show(const uint8_t *frame, uint32_t ms)
{
    max7219_draw(frame);
    return wait(ms);
}

// Plays a canned animation. Returns false if an event interrupted it.
static bool play(const step_t *steps, size_t n)
{
    for (size_t i = 0; i < n; i++) {
        max7219_set_brightness(steps[i].lvl ? steps[i].lvl - 1 : s_base_lvl);
        if (show(steps[i].frame, steps[i].ms)) {
            return false;
        }
    }
    max7219_set_brightness(s_base_lvl);
    return true;
}

// Copies `src` moved by (dx, dy) pixels; positive = right / down. Pixels moved off-screen are dropped.
static void shifted(const uint8_t *src, int dx, int dy, uint8_t *out)
{
    for (int y = 0; y < 8; y++) {
        int sy = y - dy;
        uint8_t row = (sy >= 0 && sy < 8) ? src[sy] : 0;
        if (dx >= 8 || dx <= -8) {
            out[y] = 0;
        } else {
            out[y] = dx >= 0 ? row >> dx : (uint8_t)(row << -dx);
        }
    }
}

static void set_px(uint8_t *fb, int x, int y)
{
    if (x >= 0 && x < 8 && y >= 0 && y < 8) {
        fb[y] |= 0x80 >> x;
    }
}

// ================================================================ shared pieces

static const step_t TAIL_HAPPY[] = {
    { FACE_HAPPY, 1200, LVL(8) },
};

static const step_t TAIL_SUNNY[] = {
    { SUN_A,       200, LVL(15) },
    { SUN_B,       200, LVL(15) },
    { SUN_A,       200, LVL(15) },
    { SUN_B,       200, LVL(15) },
    { FACE_HAPPY, 1200, LVL(8) },
};

static const step_t TAIL_GOODNIGHT[] = {
    { BLANK,         500, LVL(0) },
    { FACE_CONTENT, 1200, LVL(1) },
};

// Random sparks that fade out
static bool burst(void)
{
    for (int i = 0; i < 10; i++) {
        uint8_t fb[8];
        for (int r = 0; r < 8; r++) {
            fb[r] = i < 3 ? (uint8_t)esp_random() : (uint8_t)(esp_random() & esp_random() & (i < 6 ? 0xFF : esp_random()));
        }
        max7219_set_brightness(15 - i);
        if (show(fb, 70)) {
            return false;
        }
    }
    return true;
}

// ================================================================ wake word: listening styles

static const step_t ANIM_STARTLED[] = {      // woken from a nap
    { FACE_SURPRISED, 400, LVL(15) },
    { FACE_BLINK,     120, LVL(10) },
};

static const step_t WAKE_INTRO_EXCITED[] = {
    { FACE_EXCITED_WOW, 250, LVL(12) },
};
static const step_t WAKE_LOOP_EXCITED[] = {
    { FACE_EXCITED_A,   160, LVL(10) },
    { FACE_EXCITED_B,   160, LVL(10) },
    { FACE_EXCITED_A,   160, LVL(10) },
    { FACE_EXCITED_B,   160, LVL(10) },
    { FACE_EXCITED_WOW, 500, LVL(12) },
};

static const step_t WAKE_INTRO_EARS[] = {
    { FACE_SURPRISED, 300, LVL(10) },
};
static const step_t WAKE_LOOP_EARS[] = {     // sound waves = "I'm listening"
    { LISTEN_1,   150, LVL(10) },
    { LISTEN_2,   150, LVL(10) },
    { LISTEN_3,   350, LVL(10) },
    { FACE_HAPPY, 450, LVL(10) },
};

static const step_t WAKE_INTRO_ATTENTIVE[] = {
    { FACE_LOOK_UP,     200, LVL(8) },
    { FACE_EXCITED_WOW, 300, LVL(12) },
};
static const step_t WAKE_LOOP_ATTENTIVE[] = {
    { FACE_EXCITED_A,  300, LVL(10) },
    { FACE_LOOK_LEFT,  250, LVL(10) },
    { FACE_EXCITED_A,  300, LVL(10) },
    { FACE_LOOK_RIGHT, 250, LVL(10) },
};

static const step_t WAKE_INTRO_LOVE[] = {
    { FACE_LOVE, 300, LVL(12) },
};
static const step_t WAKE_LOOP_LOVE[] = {
    { FACE_LOVE,      300, LVL(12) },
    { FACE_EXCITED_A, 200, LVL(10) },
    { FACE_EXCITED_B, 200, LVL(10) },
};

typedef struct {
    const step_t *intro, *loop;
    size_t n_intro, n_loop;
} listen_style_t;

#define LISTEN_STYLE(intro, loop) { intro, loop, COUNT(intro), COUNT(loop) }

static const listen_style_t LISTEN_STYLES[] = {
    LISTEN_STYLE(WAKE_INTRO_EXCITED, WAKE_LOOP_EXCITED),
    LISTEN_STYLE(WAKE_INTRO_EARS, WAKE_LOOP_EARS),
    LISTEN_STYLE(WAKE_INTRO_ATTENTIVE, WAKE_LOOP_ATTENTIVE),
    LISTEN_STYLE(WAKE_INTRO_LOVE, WAKE_LOOP_LOVE),
};

// ================================================================ lights on

static const step_t ANIM_BULB_ON[] = {
    { BULB_DARK,     400, LVL(1) },
    { BULB_FILAMENT, 120, LVL(4) },
    { BULB_DARK,      80, LVL(1) },     // flicker
    { BULB_FILAMENT, 150, LVL(8) },
    { BULB_FILL_1,   120, LVL(10) },
    { BULB_FILL_2,   120, LVL(12) },
    { BULB_FULL,     150, LVL(15) },
    { ALL_ON,         80, LVL(15) },    // flash
    { RING_1,         60, LVL(15) },    // burst outwards
    { RING_2,         60, LVL(15) },
    { RING_3,         60, LVL(15) },
    { RING_4,         60, LVL(15) },
    { SUN_A,         200, LVL(15) },
    { SUN_B,         200, LVL(15) },
    { BULB_FULL,     700, LVL(12) },
    { FACE_HAPPY,   1200, LVL(8) },
};

static const step_t ANIM_SWITCH_ON[] = {
    { SWITCH_DOWN, 400, LVL(2) },
    { SWITCH_UP,   250, LVL(10) },
    { RING_1,       60, LVL(15) },
    { RING_2,       60, LVL(15) },
    { RING_3,       60, LVL(15) },
    { RING_4,       60, LVL(15) },
};

static bool bulb_on(void)
{
    return PLAY(ANIM_BULB_ON);
}

static bool switch_on(void)
{
    return PLAY(ANIM_SWITCH_ON) && burst() && PLAY(TAIL_HAPPY);
}

static bool sunrise(void)
{
    uint8_t fb[8];
    for (int dy = 8; dy >= 0; dy--) {
        shifted(SUN_B, 0, dy, fb);
        max7219_set_brightness(15 - dy * 15 / 8);
        if (show(fb, 120)) {
            return false;
        }
    }
    return PLAY(TAIL_SUNNY);
}

// Light pours in from the bottom, then a happy face appears cut out of it
static bool flood(void)
{
    uint8_t fb[8] = {0};
    for (int r = 7; r >= 0; r--) {
        fb[r] = 0xFF;
        max7219_set_brightness(2 + (7 - r) * 13 / 7);
        if (show(fb, 80)) {
            return false;
        }
    }
    for (int r = 0; r < 8; r++) {
        fb[r] = ~FACE_HAPPY[r];
    }
    return !show(fb, 800) && PLAY(TAIL_HAPPY);
}

static bool (*const REACT_LIGHTS_ON[])(void) = { bulb_on, switch_on, sunrise, flood };

// ================================================================ lights off

static const step_t ANIM_BULB_OFF[] = {
    { BULB_FULL,     400, LVL(15) },
    { BULB_FILL_2,   120, LVL(12) },
    { BULB_FILL_1,   120, LVL(9) },
    { BULB_FILAMENT, 150, LVL(6) },
    { BULB_DARK,      80, LVL(3) },
    { BULB_FILAMENT,  60, LVL(2) },     // last flicker
    { BULB_DARK,     400, LVL(1) },
    { BULB_DARK,     300, LVL(0) },
    { COLLAPSE_1,    100, LVL(2) },     // old-TV switch-off
    { COLLAPSE_2,     80, LVL(2) },
    { COLLAPSE_3,     80, LVL(2) },
    { COLLAPSE_4,    250, LVL(2) },
    { BLANK,         700, LVL(0) },
    { FACE_CONTENT, 1200, LVL(2) },
};

static const step_t ANIM_DOZE_OFF[] = {      // eyes get heavy...
    { FACE_SMILE,    300, LVL(4) },
    { FACE_BLINK,    250, LVL(3) },
    { FACE_SMILE,    150, LVL(3) },
    { FACE_BLINK,    350, LVL(2) },
    { FACE_SLEEP,    600, LVL(2) },
    { FACE_SLEEP_Z,  700, LVL(1) },
    { FACE_SLEEP,    600, LVL(0) },
    { BLANK,         500, LVL(0) },
    { FACE_CONTENT, 1000, LVL(1) },
};

static const step_t ANIM_SWITCH_OFF[] = {
    { SWITCH_UP,   300, LVL(8) },
    { SWITCH_DOWN, 400, LVL(3) },
};

static bool bulb_off(void)
{
    return PLAY(ANIM_BULB_OFF);
}

static bool doze_off(void)
{
    return PLAY(ANIM_DOZE_OFF);
}

static bool sunset(void)
{
    uint8_t fb[8];
    for (int dy = 0; dy <= 8; dy++) {
        shifted(SUN_A, 0, dy, fb);
        max7219_set_brightness(12 - dy * 12 / 8);
        if (show(fb, 140)) {
            return false;
        }
    }
    return PLAY(TAIL_GOODNIGHT);
}

// Switch flips down, then a moon with twinkling stars
static bool moon_night(void)
{
    static const uint8_t STARS[][2] = { { 6, 1 }, { 5, 2 }, { 7, 3 }, { 5, 5 }, { 7, 6 } };
    if (!PLAY(ANIM_SWITCH_OFF)) {
        return false;
    }
    for (int i = 0; i < 20; i++) {
        uint8_t fb[8];
        memcpy(fb, ICON_MOON, 8);
        for (size_t s = 0; s < COUNT(STARS); s++) {
            if (esp_random() % 4) {
                set_px(fb, STARS[s][0], STARS[s][1]);
            }
        }
        max7219_set_brightness(i < 10 ? 3 : 1);
        if (show(fb, 180)) {
            return false;
        }
    }
    return PLAY(TAIL_GOODNIGHT);
}

static bool (*const REACT_LIGHTS_OFF[])(void) = { bulb_off, doze_off, sunset, moon_night };

// ================================================================ lights already in that state

static const step_t ANIM_ALREADY_ON[] = {
    { ICON_CHECK, 500, LVL(8) },
    { SUN_A,      250, LVL(12) },
    { SUN_B,      250, LVL(12) },
    { FACE_WINK,  700, LVL(6) },
};

static const step_t ANIM_ALREADY_OFF[] = {
    { ICON_CHECK,    500, LVL(4) },
    { ICON_MOON,     800, LVL(1) },
    { FACE_CONTENT,  700, LVL(1) },
};

// ================================================================ no command heard

static const step_t ANIM_CONFUSED[] = {
    { FACE_CONFUSED, 700, NORMAL },
    { ICON_QUESTION, 700, NORMAL },
    { FACE_CONFUSED, 700, NORMAL },
};

static const step_t ANIM_SHRUG[] = {
    { FACE_LOOK_LEFT,  400, NORMAL },
    { FACE_LOOK_RIGHT, 400, NORMAL },
    { FACE_MEH,        300, NORMAL },
    { ICON_QUESTION,   500, NORMAL },
    { FACE_MEH,        500, NORMAL },
};

static bool confused(void)
{
    return PLAY(ANIM_CONFUSED);
}

static bool shrug(void)
{
    return PLAY(ANIM_SHRUG);
}

static bool head_shake(void)
{
    static const int8_t SHAKE[] = { -1, 1, -1, 1, 0 };
    uint8_t fb[8];
    for (size_t i = 0; i < COUNT(SHAKE); i++) {
        shifted(FACE_MEH, SHAKE[i], 0, fb);
        if (show(fb, 130)) {
            return false;
        }
    }
    return !show(FACE_MEH, 800);
}

static bool sad_tear(void)
{
    if (show(FACE_SAD, 500)) {
        return false;
    }
    for (int y = 3; y < 8; y++) {
        uint8_t fb[8];
        memcpy(fb, FACE_SAD, 8);
        set_px(fb, 1, y);
        if (show(fb, 120)) {
            return false;
        }
    }
    return !show(FACE_SAD, 600);
}

static bool (*const REACT_NO_COMMAND[])(void) = { confused, shrug, head_shake, sad_tear };

// ================================================================ playful idle animations

static const step_t ANIM_LOOK_AROUND[] = {
    { FACE_LOOK_LEFT,  700, NORMAL },
    { FACE_SMILE,      250, NORMAL },
    { FACE_LOOK_RIGHT, 700, NORMAL },
    { FACE_SMILE,      250, NORMAL },
    { FACE_LOOK_UP,    600, NORMAL },
    { FACE_SMILE,      300, NORMAL },
};

static const step_t ANIM_WINK[] = {
    { FACE_WINK,  500, NORMAL },
    { FACE_SMILE, 300, NORMAL },
    { FACE_WINK,  500, NORMAL },
    { FACE_HAPPY, 800, NORMAL },
};

static const step_t ANIM_HEARTBEAT[] = {
    { HEART_SMALL, 300, LVL(3) },
    { HEART_BIG,   150, LVL(10) },
    { HEART_SMALL, 150, LVL(3) },
    { HEART_BIG,   150, LVL(10) },
    { HEART_SMALL, 600, LVL(3) },
    { HEART_BIG,   150, LVL(10) },
    { HEART_SMALL, 150, LVL(3) },
    { HEART_BIG,   150, LVL(10) },
    { HEART_SMALL, 600, LVL(3) },
};

static const step_t ANIM_SILLY[] = {
    { FACE_TONGUE,      500, NORMAL },
    { FACE_TONGUE_WINK, 300, NORMAL },
    { FACE_TONGUE,      300, NORMAL },
    { FACE_TONGUE_WINK, 300, NORMAL },
    { FACE_TONGUE,      500, NORMAL },
};

static const step_t ANIM_SNOOZE[] = {
    { FACE_SLEEP,   700, LVL(1) },
    { FACE_SLEEP_Z, 700, LVL(1) },
    { FACE_SLEEP,   700, LVL(1) },
    { FACE_SLEEP_Z, 700, LVL(1) },
    { FACE_LOOK_UP, 500, NORMAL },      // oh! awake again
};

static const step_t ANIM_LOVE[] = {
    { FACE_SMILE,  300, NORMAL },
    { FACE_LOVE,   500, NORMAL },
    { HEART_BIG,   200, LVL(8) },
    { HEART_SMALL, 200, LVL(3) },
    { HEART_BIG,   200, LVL(8) },
    { FACE_LOVE,   800, NORMAL },
};

static const step_t ANIM_YAWN[] = {
    { FACE_SMILE,      300, NORMAL },
    { FACE_YAWN_SMALL, 250, NORMAL },
    { FACE_YAWN,       900, NORMAL },
    { FACE_YAWN_SMALL, 200, NORMAL },
    { FACE_BLINK,      250, NORMAL },
    { FACE_SMILE,      200, NORMAL },
    { FACE_BLINK,      250, NORMAL },
};

static const step_t ANIM_RECOVER[] = {
    { FACE_BLINK, 150, NORMAL },
    { FACE_SMILE, 200, NORMAL },
    { FACE_BLINK, 150, NORMAL },
};

static bool look_around(void) { return PLAY(ANIM_LOOK_AROUND); }
static bool wink(void)        { return PLAY(ANIM_WINK); }
static bool heartbeat(void)   { return PLAY(ANIM_HEARTBEAT); }
static bool silly(void)       { return PLAY(ANIM_SILLY); }
static bool snooze(void)      { return PLAY(ANIM_SNOOZE); }
static bool love(void)        { return PLAY(ANIM_LOVE); }
static bool yawn(void)        { return PLAY(ANIM_YAWN); }

static bool bounce(void)
{
    int x = rand_between(0, 6), y = rand_between(0, 6);
    int dx = (esp_random() & 1) ? 1 : -1, dy = (esp_random() & 1) ? 1 : -1;
    for (int i = 0; i < 60; i++) {
        uint8_t fb[8] = {0};
        fb[y] = fb[y + 1] = 0xC0 >> x;  // 2x2 ball
        if (show(fb, 70)) {
            return false;
        }
        if (x + dx < 0 || x + dx > 6) {
            dx = -dx;
        }
        if (y + dy < 0 || y + dy > 6) {
            dy = -dy;
        }
        x += dx;
        y += dy;
    }
    return true;
}

static bool sparkle(void)
{
    uint8_t fb[8] = {0};
    for (int i = 0; i < 50; i++) {
        for (int r = 0; r < 8; r++) {
            uint8_t born = esp_random() & esp_random() & esp_random() & esp_random();
            fb[r] = (fb[r] & (uint8_t)esp_random()) | born;
        }
        if (show(fb, 80)) {
            return false;
        }
    }
    return true;
}

static bool rain(void)
{
    uint8_t fb[8] = {0};
    for (int i = 0; i < 60; i++) {
        memmove(&fb[1], &fb[0], 7);
        fb[0] = i < 50 ? (uint8_t)(esp_random() & esp_random() & esp_random()) : 0;  // let it drain at the end
        if (show(fb, 90)) {
            return false;
        }
    }
    return true;
}

static bool spiral_px(uint8_t *fb, int x, int y, bool on)
{
    if (on) {
        fb[y] |= 0x80 >> x;
    } else {
        fb[y] &= ~(0x80 >> x);
    }
    return show(fb, 20);
}

// Fills the matrix in a spiral, then empties it the same way.
static bool spiral(void)
{
    uint8_t fb[8] = {0};
    for (int pass = 0; pass < 2; pass++) {
        bool on = pass == 0;
        int top = 0, bottom = 7, left = 0, right = 7;
        while (top <= bottom && left <= right) {
            for (int x = left; x <= right; x++) {
                if (spiral_px(fb, x, top, on)) {
                    return false;
                }
            }
            top++;
            for (int y = top; y <= bottom; y++) {
                if (spiral_px(fb, right, y, on)) {
                    return false;
                }
            }
            right--;
            for (int x = right; x >= left && top <= bottom; x--) {
                if (spiral_px(fb, x, bottom, on)) {
                    return false;
                }
            }
            bottom--;
            for (int y = bottom; y >= top && left <= right; y--) {
                if (spiral_px(fb, left, y, on)) {
                    return false;
                }
            }
            left++;
        }
    }
    return true;
}

// Sunglasses slide down onto the face
static bool cool(void)
{
    uint8_t fb[8], glasses[8];
    for (int dy = -3; dy < 0; dy++) {
        shifted(GLASSES, 0, dy, glasses);
        for (int r = 0; r < 8; r++) {
            fb[r] = FACE_SMILE[r] | glasses[r];
        }
        if (show(fb, 180)) {
            return false;
        }
    }
    return !show(FACE_COOL, 1800);
}

static bool dizzy(void)
{
    static const int8_t WOBBLE[] = { 0, 1, 0, -1 };
    uint8_t fb[8];
    for (int i = 0; i < 12; i++) {
        shifted((i & 1) ? FACE_DIZZY_B : FACE_DIZZY, WOBBLE[i % 4], 0, fb);
        if (show(fb, 130)) {
            return false;
        }
    }
    return PLAY(ANIM_RECOVER);
}

static bool laugh(void)
{
    uint8_t fb[8];
    for (int i = 0; i < 10; i++) {
        shifted(FACE_LAUGH, 0, i & 1, fb);
        if (show(fb, 110)) {
            return false;
        }
    }
    return true;
}

// Face slides off, then peeks back in from the other side
static bool peekaboo(void)
{
    uint8_t fb[8];
    for (int dx = 0; dx >= -8; dx--) {
        shifted(FACE_SMILE, dx, 0, fb);
        if (show(fb, 60)) {
            return false;
        }
    }
    if (wait(600)) {
        return false;
    }
    for (int dx = 8; dx >= 4; dx--) {
        shifted(FACE_LOOK_LEFT, dx, 0, fb);
        if (show(fb, 80)) {
            return false;
        }
    }
    if (wait(700)) {
        return false;
    }
    for (int dx = 4; dx <= 8; dx++) {
        shifted(FACE_LOOK_LEFT, dx, 0, fb);
        if (show(fb, 40)) {
            return false;
        }
    }
    if (wait(400)) {
        return false;
    }
    for (int dx = 8; dx >= 0; dx--) {
        shifted(FACE_HAPPY, dx, 0, fb);
        if (show(fb, 60)) {
            return false;
        }
    }
    return !wait(600);
}

static bool fireworks(void)
{
    for (int n = 0; n < 3; n++) {
        int cx = rand_between(2, 5), cy = rand_between(1, 3);
        uint8_t fb[8];
        max7219_set_brightness(s_base_lvl);
        for (int y = 7; y >= cy; y--) {         // rocket climbs
            memset(fb, 0, 8);
            set_px(fb, cx, y);
            if (show(fb, 60)) {
                return false;
            }
        }
        for (int r = 1; r <= 3; r++) {          // bang
            memset(fb, 0, 8);
            for (int dx = -1; dx <= 1; dx++) {
                for (int dy = -1; dy <= 1; dy++) {
                    if (dx || dy) {
                        set_px(fb, cx + dx * r, cy + dy * r);
                    }
                }
            }
            max7219_set_brightness(15 - r * 3);
            if (show(fb, 90)) {
                return false;
            }
        }
        for (int i = 0; i < 4; i++) {           // sparks drift down and fade
            uint8_t next[8];
            shifted(fb, 0, 1, next);
            for (int r = 0; r < 8; r++) {
                fb[r] = next[r] & (uint8_t)esp_random();
            }
            max7219_set_brightness(4 - i);
            if (show(fb, 100)) {
                return false;
            }
        }
    }
    max7219_set_brightness(s_base_lvl);
    return true;
}

// A little worm wandering around
static bool worm(void)
{
    static const int DX[4] = { 1, 0, -1, 0 }, DY[4] = { 0, 1, 0, -1 };
    int xs[4], ys[4];
    int x = rand_between(0, 7), y = rand_between(0, 7), dir = esp_random() % 4;
    for (int i = 0; i < 4; i++) {
        xs[i] = x;
        ys[i] = y;
    }
    for (int step = 0; step < 60; step++) {
        if (esp_random() % 4 == 0) {
            dir = (dir + ((esp_random() & 1) ? 1 : 3)) % 4;    // turn left or right, never back
        }
        for (int tries = 0; tries < 4; tries++) {
            int nx = x + DX[dir], ny = y + DY[dir];
            if (nx >= 0 && nx < 8 && ny >= 0 && ny < 8) {
                break;
            }
            dir = (dir + 1) % 4;
        }
        x += DX[dir];
        y += DY[dir];
        memmove(&xs[1], &xs[0], 3 * sizeof(int));
        memmove(&ys[1], &ys[0], 3 * sizeof(int));
        xs[0] = x;
        ys[0] = y;

        uint8_t fb[8] = {0};
        for (int i = 0; i < 4; i++) {
            set_px(fb, xs[i], ys[i]);
        }
        if (show(fb, 90)) {
            return false;
        }
    }
    return true;
}

static bool dance(void)
{
    uint8_t fb[8];
    for (int beat = 0; beat < 12; beat++) {
        if (beat % 4 == 3) {
            shifted(ICON_NOTE, 0, beat % 8 == 3 ? 0 : -1, fb);
        } else {
            shifted(FACE_HAPPY, (beat & 1) ? 1 : -1, 0, fb);
        }
        if (show(fb, 250)) {
            return false;
        }
    }
    return true;
}

static bool (*const PLAYFUL[])(void) = {
    look_around, wink, heartbeat, silly, snooze, bounce, sparkle, rain, spiral,
    love, yawn, cool, dizzy, laugh, peekaboo, fireworks, worm, dance,
};

// Plays the playful animations in shuffled order, so every one gets a turn before any repeats.
static void play_random_playful(void)
{
    static uint8_t bag[COUNT(PLAYFUL)];
    static size_t left;
    if (left == 0) {
        for (size_t i = 0; i < COUNT(PLAYFUL); i++) {
            bag[i] = i;
        }
        for (size_t i = COUNT(PLAYFUL) - 1; i > 0; i--) {
            size_t j = esp_random() % (i + 1);
            uint8_t t = bag[i];
            bag[i] = bag[j];
            bag[j] = t;
        }
        left = COUNT(PLAYFUL);
    }
    max7219_set_brightness(s_base_lvl);
    PLAYFUL[bag[--left]]();
}

// ================================================================ idle

static const step_t ANIM_BLINK[] = {
    { FACE_BLINK, 120, NORMAL },
};

static const step_t ANIM_DOUBLE_BLINK[] = {
    { FACE_BLINK, 100, NORMAL },
    { FACE_SMILE, 120, NORMAL },
    { FACE_BLINK, 100, NORMAL },
};

static const step_t ANIM_DOZING[] = {        // asleep after a long time without being talked to
    { FACE_SLEEP,   1500, LVL(0) },
    { FACE_SLEEP_Z, 1500, LVL(0) },
};

// ================================================================ other commands

static const step_t ANIM_HELLO[] = {
    { FACE_HAPPY, 300, LVL(8) },
    { ICON_HI,    900, LVL(10) },
    { FACE_HAPPY, 250, LVL(8) },
    { ICON_HI,    600, LVL(10) },
    { FACE_WINK,  800, LVL(8) },
};

static const step_t ANIM_LOVE_REPLY[] = {
    { FACE_LOVE,    500, LVL(10) },
    { HEART_BIG,    180, LVL(12) },
    { HEART_SMALL,  180, LVL(4) },
    { HEART_BIG,    180, LVL(12) },
    { HEART_SMALL,  180, LVL(4) },
    { HEART_BIG,    180, LVL(12) },
    { HEART_SMALL,  400, LVL(4) },
    { FACE_LOVE,   1000, LVL(8) },
};

static const step_t ANIM_MUTED[] = {
    { ICON_SOUND,  400, LVL(8) },
    { ICON_MUTE,  1200, LVL(8) },
    { FACE_WINK,   600, NORMAL },
};

static const step_t ANIM_UNMUTED[] = {
    { ICON_MUTE,   300, LVL(8) },
    { ICON_SOUND, 1200, LVL(8) },
    { FACE_HAPPY,  600, NORMAL },
};

static bool party(void)
{
    return dance() && burst() && fireworks() && laugh();
}

// Shows the new idle brightness as a bar
static void change_brightness(int delta)
{
    s_bright_adj += delta;
    if (s_bright_adj < -MATRIX_BRIGHTNESS) {
        s_bright_adj = -MATRIX_BRIGHTNESS;
    } else if (s_bright_adj > 15 - NIGHT_BRIGHTNESS) {
        s_bright_adj = 15 - NIGHT_BRIGHTNESS;
    }
    settings_set("bright_adj", s_bright_adj);
    s_base_lvl = idle_level();

    uint8_t fb[8] = {0};
    int width = 1 + s_base_lvl * 7 / 15;
    fb[3] = fb[4] = (uint8_t)(0xFF << (8 - width));
    max7219_set_brightness(s_base_lvl);
    if (!show(fb, 900)) {
        show(FACE_SMILE, 500);
    }
}

// ================================================================ task

static void handle_event(ui_event_t evt)
{
    static int last_listen = -1, last_on = -1, last_off = -1, last_none = -1;

    switch (evt) {
    case UI_EVT_WAKE: {
        if (s_dozing && !PLAY(ANIM_STARTLED)) {
            break;
        }
        // Keep the listening animation going until the voice task reports what it heard;
        // the time limit is just a safety net.
        const listen_style_t *style = &LISTEN_STYLES[pick(COUNT(LISTEN_STYLES), &last_listen)];
        if (!play(style->intro, style->n_intro)) {
            break;
        }
        int64_t until = now_ms() + COMMAND_TIMEOUT_MS + 2000;
        while (now_ms() < until && play(style->loop, style->n_loop)) {
        }
        break;
    }
    case UI_EVT_LIGHTS_ON:
        REACT_LIGHTS_ON[pick(COUNT(REACT_LIGHTS_ON), &last_on)]();
        break;
    case UI_EVT_LIGHTS_OFF:
        REACT_LIGHTS_OFF[pick(COUNT(REACT_LIGHTS_OFF), &last_off)]();
        break;
    case UI_EVT_NO_COMMAND:
        REACT_NO_COMMAND[pick(COUNT(REACT_NO_COMMAND), &last_none)]();
        break;
    case UI_EVT_ALREADY_ON:
        PLAY(ANIM_ALREADY_ON);
        break;
    case UI_EVT_ALREADY_OFF:
        PLAY(ANIM_ALREADY_OFF);
        break;
    case UI_EVT_GOOD_MORNING:
        sunrise();
        break;
    case UI_EVT_GOOD_NIGHT:
        s_nap_requested = moon_night();
        break;
    case UI_EVT_HELLO:
        PLAY(ANIM_HELLO);
        break;
    case UI_EVT_LOVE:
        PLAY(ANIM_LOVE_REPLY);
        break;
    case UI_EVT_PARTY:
        party();
        break;
    case UI_EVT_MUTED:
        PLAY(ANIM_MUTED);
        break;
    case UI_EVT_UNMUTED:
        PLAY(ANIM_UNMUTED);
        break;
    case UI_EVT_SLEEP:
        s_nap_requested = PLAY(ANIM_YAWN);
        break;
    case UI_EVT_DIMMER:
        change_brightness(-2);
        break;
    case UI_EVT_BRIGHTER:
        change_brightness(+2);
        break;
    }
}

static void display_task(void *arg)
{
    spiral();   // boot hello

    int64_t last_activity = now_ms();
    int64_t next_blink = last_activity + rand_between(2000, 5000);
    int64_t next_playful = last_activity + IDLE_PLAYFUL_AFTER_MS;

    for (;;) {
        if (s_has_pending) {
            ui_event_t evt = s_pending;
            s_has_pending = false;
            handle_event(evt);
            s_dozing = false;
            last_activity = now_ms();
            if (s_nap_requested) {
                s_nap_requested = false;
                last_activity -= DOZE_AFTER_MS;     // fall asleep straight away
            }
            next_blink = last_activity + rand_between(2000, 5000);
            next_playful = last_activity + IDLE_PLAYFUL_AFTER_MS;
            continue;
        }

        s_base_lvl = idle_level();

        if (now_ms() - last_activity >= DOZE_AFTER_MS) {
            s_dozing = true;    // nap until somebody says the wake word
            PLAY(ANIM_DOZING);
            continue;
        }

        // Idle: smiley face that blinks now and then
        max7219_set_brightness(s_base_lvl);
        max7219_draw(FACE_SMILE);
        int64_t next = next_blink < next_playful ? next_blink : next_playful;
        if (last_activity + DOZE_AFTER_MS < next) {
            next = last_activity + DOZE_AFTER_MS;
        }
        int64_t now = now_ms();
        if (wait(next > now ? next - now : 0)) {
            continue;
        }

        if (now_ms() >= next_playful) {
            play_random_playful();
            next_playful = now_ms() + rand_between(PLAYFUL_GAP_MIN_MS, PLAYFUL_GAP_MAX_MS);
            next_blink = now_ms() + rand_between(2000, 5000);
        } else if (now_ms() >= next_blink) {
            if (esp_random() % 4) {
                PLAY(ANIM_BLINK);
            } else {
                PLAY(ANIM_DOUBLE_BLINK);
            }
            next_blink = now_ms() + rand_between(2000, 6000);
        }
    }
}

void display_start(void)
{
    s_queue = xQueueCreate(8, sizeof(ui_event_t));
    s_bright_adj = settings_get("bright_adj", 0);
    max7219_init();
    xTaskCreatePinnedToCore(display_task, "display", 4096, NULL, 4, NULL, 0);
}

void display_post(ui_event_t evt)
{
    xQueueSend(s_queue, &evt, 0);
}
