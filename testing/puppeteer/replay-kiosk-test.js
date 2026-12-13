// Tests the replay kiosk's handling of replay messages sent by the timer
// (RACE_STARTS, REPLAY, CANCEL, ...).
//
// The replay page normally gets its messages by polling (or via a websocket).
// These tests suppress that polling and call handle_replay_message() directly,
// with a fake g_recorder standing in for the real CircularFrameBuffer.

const assert = require('./assert.js');

const puppeteer = require('puppeteer');

var root = 'http://localhost/derbynet';
if (process.argv.length > 2) {
  root = process.argv[2];
}
if (root.substring(0, 'http://'.length) != 'http://') {
  root = 'http://' + root;
}
if (root.substring(root.length - 1) == '/') {
  root = root.substring(0, root.length - 1);
}

var debugging = false;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

puppeteer.launch({devtools: debugging}).then(async browser => {
  // Opens a fresh replay page with polling disabled and a fake recorder.
  async function new_replay_page() {
    const page = await browser.newPage();
    if (debugging) {
      page.on('console', msg => { console.log('REMOTE: ' + msg._text); });
    }

    // These must be installed before the page's scripts run.
    await page.evaluateOnNewDocument(() => {
      // Don't let the page poll the server; these tests drive the messages
      // explicitly.
      const real_set_interval = window.setInterval;
      window.setInterval = function(fn, ms) {
        if (fn && fn.name == 'poll_once_for_replay') {
          return 0;
        }
        return real_set_interval.apply(this, arguments);
      };

      // Prevent a real camera (if there happens to be one) from replacing our
      // fake g_recorder.
      try {
        Object.defineProperty(navigator, 'mediaDevices', {
          value: undefined,
          configurable: true
        });
      } catch (e) {
      }
    });

    await page.goto(root + '/replay.php');

    await page.evaluate(() => {
      // Don't accept replay messages from a websocket either.
      if (g_trigger_websocket && g_trigger_websocket.close) {
        g_trigger_websocket.close();
      }
      // Stop the remote-camera poller that the page may have started.
      if (g_remote_poller && g_remote_poller.close) {
        g_remote_poller.close();
        g_remote_poller = null;
      }

      // Make jQuery's sliding show/hide complete without a visible delay.
      $.fx.off = true;

      // No delay between the end of the heat and playback, and no camera lag.
      $("#delay").val(0);
      $("#lag").val(0);

      window.__playback_calls = [];
      window.__recording_length_calls = [];
      g_recorder = {
        set_recording_length: function(length) {
          window.__recording_length_calls.push(length);
        },
        start_recording: function() {},
        stop_recording: function() {},
        playback: function(canvas, count, rate, duration) {
          window.__playback_calls.push({count: count, rate: rate, duration: duration});
        }
      };
    });

    return page;
  }

  async function emit(page, message) {
    await page.evaluate((message) => { handle_replay_message(message); }, message);
  }

  async function playback_calls(page) {
    return page.evaluate(() => { return window.__playback_calls; });
  }

  async function recording_length_calls(page) {
    return page.evaluate(() => { return window.__recording_length_calls; });
  }

  async function max_recording_length(page) {
    return page.evaluate(() => { return g_replay_options.length; });
  }

  async function wait_for_playback(page, count, timeout) {
    await page.waitForFunction((count) => {
      return window.__playback_calls.length >= count;
    }, {timeout: timeout || 3000}, count);
  }

  // =====================================================================
  console.log("RACE_STARTS triggers playback after the timeout");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      await emit(page, "RACE_STARTS 1000 3 75");

      // The recorder keeps its configured maximum length, even though the
      // message asks for a shorter playback.
      assert.equal([max_length], await recording_length_calls(page));

      // Nothing should happen before the timeout (skipback) elapses.
      await sleep(300);
      assert.equal([], await playback_calls(page));

      await wait_for_playback(page, 1);
      assert.equal([{count: 3, rate: 75, duration: 1000}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("REPLAY triggers playback immediately");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      // A short playback duration: REPLAY plays immediately rather than
      // waiting for the timeout.
      await emit(page, "REPLAY 500 4 80");
      assert.equal([max_length], await recording_length_calls(page));

      await wait_for_playback(page, 1, 1000);
      assert.equal([{count: 4, rate: 80, duration: 500}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("REPLAY pre-empts the delayed playback from RACE_STARTS");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      await emit(page, "RACE_STARTS 1000 2 50");
      assert.equal([max_length], await recording_length_calls(page));
      await sleep(100);
      // The RACE_STARTS timeout hasn't elapsed yet.
      assert.equal([], await playback_calls(page));

      await emit(page, "REPLAY 500 5 25");
      assert.equal([max_length, max_length], await recording_length_calls(page));

      await wait_for_playback(page, 1);

      // Wait well past the RACE_STARTS timeout.  The pre-empted timeout must
      // not produce a second playback.
      await sleep(1200);
      assert.equal([{count: 5, rate: 25, duration: 500}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("CANCEL pre-empts the delayed playback from RACE_STARTS");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      await emit(page, "RACE_STARTS 1000 2 50");
      assert.equal([max_length], await recording_length_calls(page));
      await emit(page, "CANCEL");

      // Wait well past the RACE_STARTS timeout; playback must never happen.
      await sleep(1300);
      assert.equal([], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  if (!debugging) {
    await browser.close();
  }
});
