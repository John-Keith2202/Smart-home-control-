#include "buzzer.h"

#include <stddef.h>
#include <stdint.h>
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "driver/ledc.h"
#include "board_config.h"
#include "settings.h"

// A note: frequency in Hz (0 = silence) and duration in ms.
// Kept short on purpose so the acknowledgements don't get tiring. An active buzzer
// ignores the pitch, so the sounds also differ by rhythm:
//   wake = tick, on = tick-tick, off = one soft longer tone, ack = tiny tick, no command = silent
typedef struct {
    uint16_t hz;
    uint16_t ms;
} note_t;

static const note_t WAKE[]       = { { 2093, 35 } };
static const note_t LIGHTS_ON[]  = { { 1568, 30 }, { 0, 80 }, { 2093, 30 } };
static const note_t LIGHTS_OFF[] = { { 1047, 90 } };
static const note_t ACK[]        = { { 1568, 25 } };
static const note_t PARTY[]      = { { 1568, 25 }, { 0, 90 }, { 1760, 25 }, { 0, 90 }, { 2093, 25 } };

#define SOUND(notes) { notes, sizeof(notes) / sizeof(notes[0]) }

static const struct {
    const note_t *notes;
    size_t n;
} SOUNDS[] = {
    [BUZZ_WAKE]       = SOUND(WAKE),
    [BUZZ_LIGHTS_ON]  = SOUND(LIGHTS_ON),
    [BUZZ_LIGHTS_OFF] = SOUND(LIGHTS_OFF),
    [BUZZ_NO_COMMAND] = { NULL, 0 },    // silent: the confused face already says it
    [BUZZ_ACK]        = SOUND(ACK),
    [BUZZ_PARTY]      = SOUND(PARTY),
};

#if BUZZER_PASSIVE
#define PWM_HZ      2000                            // replaced by each note's pitch
#define FULL_DUTY   512                             // 50% duty is a passive buzzer's loudest
#else
#define PWM_HZ      20000                           // chops the active buzzer's supply above hearing range
#define FULL_DUTY   1024                            // 100% = always on
#endif

static QueueHandle_t s_queue;
static volatile bool s_muted;

static void tone(uint16_t hz)
{
#if BUZZER_PASSIVE
    if (hz) {
        ledc_set_freq(LEDC_LOW_SPEED_MODE, LEDC_TIMER_0, hz);
    }
#endif
    ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0, hz ? FULL_DUTY * BUZZER_VOLUME / 100 : 0);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0);
}

// Plays sounds on its own task so the voice task never stops listening.
static void buzzer_task(void *arg)
{
    buzz_t sound;
    for (;;) {
        xQueueReceive(s_queue, &sound, portMAX_DELAY);
        for (size_t i = 0; i < SOUNDS[sound].n && !s_muted; i++) {
            tone(SOUNDS[sound].notes[i].hz);
            vTaskDelay(pdMS_TO_TICKS(SOUNDS[sound].notes[i].ms));
        }
        tone(0);
    }
}

void buzzer_start(void)
{
    ledc_timer_config_t timer = {
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .timer_num = LEDC_TIMER_0,
        .duty_resolution = LEDC_TIMER_10_BIT,
        .freq_hz = PWM_HZ,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    ESP_ERROR_CHECK(ledc_timer_config(&timer));
    ledc_channel_config_t channel = {
        .gpio_num = BUZZER_GPIO,
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .channel = LEDC_CHANNEL_0,
        .timer_sel = LEDC_TIMER_0,
        .duty = 0,
    };
    ESP_ERROR_CHECK(ledc_channel_config(&channel));

    s_muted = settings_get("muted", 0);
    s_queue = xQueueCreate(4, sizeof(buzz_t));
    xTaskCreatePinnedToCore(buzzer_task, "buzzer", 3072, NULL, 4, NULL, 0);
}

void buzzer_play(buzz_t sound)
{
    xQueueSend(s_queue, &sound, 0);
}

void buzzer_set_muted(bool muted)
{
    s_muted = muted;
    settings_set("muted", muted);
}
