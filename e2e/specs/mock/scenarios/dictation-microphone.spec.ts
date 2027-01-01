import { expect, test } from '../fixtures';
import type { Page } from '@playwright/test';
import en from '../../../../client/src/locales/en/translation.json';
import { NEW_CHAT_PATH } from '../helpers';

/**
 * A take of external dictation holds the microphone for as long as it runs, through the
 * recorder's capture, which the mic button's voice bars read as well. However the take ends, and whatever the user does while the
 * browser is still granting the microphone, no capture may be left running afterwards: a stray
 * one keeps the browser's recording indicator on behind a composer that offers no way to stop it.
 *
 * The microphone is the one device the harness lacks, so `getUserMedia` hands the page a
 * generated tone and keeps a ledger of every capture it opened. The upload is answered in the
 * page: the harness caps `/api/files/speech/stt` at two requests a minute per user, and every
 * project here signs in as the same user.
 */

type Ledger = {
  /** Every capture the page asked for, in order. */
  opened: number;
  /** Audio tracks of those captures that have not been stopped. */
  live: () => number;
  /** Answers the request a held microphone is still sitting on. */
  grant: () => void;
  /** Ends every track of the first capture, the recorder's, as a browser does when it takes
   *  the device away: the page never asks for it. */
  endRecorder: () => void;
};

declare global {
  interface Window {
    microphone: Ledger;
  }
}

const TRANSCRIPT = 'dictated through one recorder';

/** `holdFirst` keeps the first microphone request pending until `grant()`, as a permission
 *  prompt or a headset switching profile does. */
async function openComposer(page: Page, { holdFirst = false }: { holdFirst?: boolean } = {}) {
  await page.route('**/api/files/speech/config/get', (route) =>
    route.fulfill({ json: { sttExternal: true, engineSTT: 'external', speechToText: true } }),
  );
  await page.addInitScript((hold) => {
    for (const [key, value] of Object.entries({
      engineSTT: 'external',
      speechToText: true,
      autoTranscribeAudio: false,
      autoSendText: -1,
    })) {
      localStorage.setItem(key, JSON.stringify(value));
    }
    const streams: MediaStream[] = [];
    const waiting: Array<() => void> = [];
    window.microphone = {
      opened: 0,
      live: () =>
        streams
          .flatMap((stream) => stream.getAudioTracks())
          .filter((track) => track.readyState === 'live').length,
      grant: () => waiting.splice(0).forEach((resolve) => resolve()),
      endRecorder: () => streams[0]?.getAudioTracks().forEach((track) => track.stop()),
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const context = new AudioContext();
        const output = context.createMediaStreamDestination();
        const tone = context.createOscillator();
        tone.connect(output);
        tone.start();
        streams.push(output.stream);
        window.microphone.opened += 1;
        if (hold && window.microphone.opened === 1) {
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        return output.stream;
      },
    });
  }, holdFirst);
  await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
}

async function answerUploads(page: Page, text: string) {
  const uploads: string[] = [];
  await page.route('**/api/files/speech/stt', (route) => {
    uploads.push(route.request().method());
    return route.fulfill({ json: { text } });
  });
  return uploads;
}

const composer = (page: Page) => page.locator('form:has(#prompt-textarea)');
const button = (page: Page, name: string) =>
  composer(page).getByRole('button', { name, exact: true });
const opened = (page: Page) => page.evaluate(() => window.microphone.opened);
const live = (page: Page) => page.evaluate(() => window.microphone.live());

/** Starts a take and waits until the mic's voice bars are live. They read the recorder's own
 *  capture, so exactly one is running and no waveform is drawn in the field. */
async function startTake(page: Page) {
  await button(page, en.com_ui_use_micrphone).click();
  await expect(button(page, en.com_ui_stop)).toBeVisible();
  await expect(composer(page).locator('.lc-voice-bars[data-live]')).toBeVisible();
  await expect(composer(page).locator('canvas')).toHaveCount(0);
  await expect(composer(page).getByText(en.com_ui_voice_listening)).toBeVisible();
  expect(await live(page)).toBe(1);
}

test.describe('dictation microphone', () => {
  test('stopping a take lets go of the recorder @scenario:stopped-dictation-releases-every-microphone-capture', async ({
    page,
  }) => {
    const uploads = await answerUploads(page, TRANSCRIPT);
    await openComposer(page);
    await startTake(page);

    await button(page, en.com_ui_stop).click();

    await expect(page.getByTestId('text-input')).toHaveValue(TRANSCRIPT);
    expect(uploads).toHaveLength(1);
    await expect.poll(() => live(page)).toBe(0);
  });

  test('cancelling a take lets go of the recorder and sends nothing @scenario:cancelled-dictation-releases-every-microphone-capture', async ({
    page,
  }) => {
    const uploads = await answerUploads(page, TRANSCRIPT);
    await openComposer(page);
    await startTake(page);

    await button(page, en.com_ui_cancel).click();

    await expect(button(page, en.com_ui_use_micrphone)).toBeVisible();
    await expect.poll(() => live(page)).toBe(0);
    expect(uploads).toHaveLength(0);
    await expect(page.getByTestId('text-input')).toHaveValue('');
  });

  test('a take after a cancelled one starts cleanly and is transcribed @scenario:dictation-after-a-cancelled-take-starts-cleanly', async ({
    page,
  }) => {
    const uploads = await answerUploads(page, TRANSCRIPT);
    await openComposer(page);
    await startTake(page);
    await button(page, en.com_ui_cancel).click();
    await expect(button(page, en.com_ui_use_micrphone)).toBeVisible();
    await expect.poll(() => live(page)).toBe(0);

    await startTake(page);
    await button(page, en.com_ui_stop).click();

    await expect(page.getByTestId('text-input')).toHaveValue(TRANSCRIPT);
    expect(uploads).toHaveLength(1);
    await expect.poll(() => live(page)).toBe(0);
  });

  test('a recording the browser ends by itself ends the take and is transcribed @scenario:browser-ended-dictation-ends-the-take-and-is-transcribed', async ({
    page,
  }) => {
    const uploads = await answerUploads(page, TRANSCRIPT);
    await openComposer(page);
    await startTake(page);

    await page.evaluate(() => window.microphone.endRecorder());

    await expect(button(page, en.com_ui_use_micrphone)).toBeVisible();
    await expect(page.getByTestId('text-input')).toHaveValue(TRANSCRIPT);
    expect(uploads).toHaveLength(1);
    await expect.poll(() => live(page)).toBe(0);
  });

  test('a take after a browser-ended one starts cleanly and is transcribed @scenario:dictation-after-a-browser-ended-take-starts-cleanly', async ({
    page,
  }) => {
    const uploads = await answerUploads(page, TRANSCRIPT);
    await openComposer(page);
    await startTake(page);
    await page.evaluate(() => window.microphone.endRecorder());
    await expect(button(page, en.com_ui_use_micrphone)).toBeVisible();
    await expect(page.getByTestId('text-input')).toHaveValue(TRANSCRIPT);
    await expect.poll(() => live(page)).toBe(0);
    await page.getByTestId('text-input').fill('');

    await startTake(page);
    await button(page, en.com_ui_stop).click();

    await expect(page.getByTestId('text-input')).toHaveValue(TRANSCRIPT);
    expect(uploads).toHaveLength(2);
    await expect.poll(() => live(page)).toBe(0);
  });

  test('pressing the microphone twice before the browser answers records once and leaves nothing running @scenario:double-start-records-once-and-leaves-nothing-running', async ({
    page,
  }) => {
    const uploads = await answerUploads(page, TRANSCRIPT);
    await openComposer(page, { holdFirst: true });

    await button(page, en.com_ui_use_micrphone).click();
    await expect.poll(() => opened(page)).toBe(1);
    await button(page, en.com_ui_use_micrphone).click();
    /* The second press rides on the request already open instead of asking again. */
    expect(await opened(page)).toBe(1);

    await page.evaluate(() => window.microphone.grant());
    await expect(button(page, en.com_ui_stop)).toBeVisible();
    await button(page, en.com_ui_stop).click();

    await expect(page.getByTestId('text-input')).toHaveValue(TRANSCRIPT);
    expect(uploads).toHaveLength(1);
    await expect.poll(() => live(page)).toBe(0);
  });
});
