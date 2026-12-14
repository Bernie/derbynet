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

      // No delay between the end of the heat and playback, and no additional
      // playback delay.
      $("#delay").val(0);
      $("#playback-delay").val(0);

      window.__playback_calls = [];
      window.__recording_length_calls = [];

      // Mock setTimeout so tests can assert the requested delays without
      // actually waiting.  Callbacks run only when a test invokes them.
      window.__timeout_calls = [];
      window.__cleared_timeouts = [];
      window.setTimeout = function(fn, delay) {
        const id = 'mock-timeout-' + (window.__timeout_calls.length + 1);
        window.__timeout_calls.push({id: id, fn: fn, delay: delay});
        return id;
      };
      window.clearTimeout = function(id) {
        window.__cleared_timeouts.push(id);
      };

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

  async function set_padding(page, seconds) {
    await page.evaluate((seconds) => { $("#replay-padding").val(seconds); }, seconds);
  }

  async function set_playback_delay(page, seconds) {
    await page.evaluate((seconds) => { $("#playback-delay").val(seconds); }, seconds);
  }

  // Returns the delays passed to the mocked window.setTimeout.
  async function timeout_delays(page) {
    return page.evaluate(() => {
      return window.__timeout_calls.map((call) => call.delay);
    });
  }

  async function cleared_timeouts(page) {
    return page.evaluate(() => { return window.__cleared_timeouts; });
  }

  // Runs the callback registered by the indexed mocked setTimeout call.
  async function run_timeout(page, index) {
    await page.evaluate((index) => { window.__timeout_calls[index].fn(); }, index);
  }

  // Replaces the recorder's playback with one that drives the capture callbacks
  // immediately, and spies on VideoCapture/upload_video so tests can confirm
  // exactly what gets uploaded.
  async function install_upload_spy(page) {
    await page.evaluate(() => {
      window.__video_capture_count = 0;
      window.__video_stop_count = 0;
      window.__uploads = [];
      window.__last_playback_length = 0;
      window.VideoCapture = function(stream) {
        window.__video_capture_count++;
        this.stop = function(cb) {
          window.__video_stop_count++;
          cb(new Blob(['video']));
        };
      };
      window.upload_video = function(root, blob) {
        window.__uploads.push({root: root, size: blob.size});
      };
      g_upload_videos = true;
      g_video_name_root = 'TestHeat';
      g_recorder.playback = function(canvas, count, rate, length,
                                     on_precanvas, on_playback_finished, on_done) {
        window.__last_playback_length = length;
        const pre_canvas = document.createElement('canvas');
        pre_canvas.width = 2;
        pre_canvas.height = 2;
        on_precanvas(pre_canvas);
        // Only the first pass is captured and uploaded.
        for (let i = 0; i < count; ++i) {
          on_playback_finished();
        }
        on_done();
      };
    });
  }

  async function upload_results(page) {
    return page.evaluate(() => {
      return {
        capture_count: window.__video_capture_count,
        stop_count: window.__video_stop_count,
        uploads: window.__uploads,
        playback_length: window.__last_playback_length
      };
    });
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
  console.log("RACE_STARTS schedules playback after the message's duration");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      await emit(page, "RACE_STARTS 1000 3 75");

      // The recorder keeps its configured maximum length, even though the
      // message asks for a shorter playback.
      assert.equal([max_length], await recording_length_calls(page));

      // Nothing should happen until the timeout fires; the mock records the
      // requested delay instead of actually waiting.
      assert.equal([1000], await timeout_delays(page));
      assert.equal([], await playback_calls(page));

      await run_timeout(page, 0);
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
  console.log("replay-padding is added to the REPLAY playback duration");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      await set_padding(page, 1.0);
      await emit(page, "REPLAY 500 4 80");
      // The buffer keeps the configured maximum plus the padding.
      assert.equal([max_length + 1000], await recording_length_calls(page));

      await wait_for_playback(page, 1, 1000);
      // The 500 ms from the message plus 1 second of padding.
      assert.equal([{count: 4, rate: 80, duration: 1500}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("playback-delay delays REPLAY triggering without changing its duration");
  {
    const page = await new_replay_page();
    try {
      await set_playback_delay(page, 0.6);
      await emit(page, "REPLAY 500 4 80");

      // Playback is scheduled for the playback delay, not run immediately.
      assert.equal([600], await timeout_delays(page));
      assert.equal([], await playback_calls(page));

      await run_timeout(page, 0);
      // The delay affects only when playback starts, not how long it lasts.
      assert.equal([{count: 4, rate: 80, duration: 500}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("playback-delay delays the RACE_STARTS timeout without changing its duration");
  {
    const page = await new_replay_page();
    try {
      await set_playback_delay(page, 0.6);
      await emit(page, "RACE_STARTS 500 2 50");

      // The timeout is the message duration (500 ms) plus the playback delay
      // (600 ms).
      assert.equal([1100], await timeout_delays(page));
      assert.equal([], await playback_calls(page));

      await run_timeout(page, 0);
      // The delay does not extend the replay duration.
      assert.equal([{count: 2, rate: 50, duration: 500}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("replay-padding is not added to RACE_STARTS playback or timeout");
  {
    const page = await new_replay_page();
    try {
      const max_length = await max_recording_length(page);
      await set_padding(page, 1.0);
      await emit(page, "RACE_STARTS 1000 2 50");
      // The timeout replay keeps the configured maximum, without padding.
      assert.equal([max_length], await recording_length_calls(page));

      // The RACE_STARTS timeout and playback both use the message's duration
      // (1 s), not the padded duration.
      assert.equal([1000], await timeout_delays(page));
      await run_timeout(page, 0);
      assert.equal([{count: 2, rate: 50, duration: 1000}], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("Replay upload reflects the message duration plus padding");
  {
    const page = await new_replay_page();
    try {
      await set_padding(page, 1.0);
      await install_upload_spy(page);
      await emit(page, "REPLAY 500 3 50");
      await page.waitForFunction(() => window.__uploads.length > 0, {timeout: 1000});

      const result = await upload_results(page);
      // One capture, stopped after the first pass, producing one upload.
      assert.equal(1, result.capture_count);
      assert.equal(1, result.stop_count);
      assert.equal([{root: 'TestHeat', size: 5}], result.uploads);
      // The uploaded pass covers 500 ms from the message plus 1 s padding.
      assert.equal(1500, result.playback_length);
    } finally {
      await page.close();
    }
  }

  // =====================================================================
  console.log("Timeout-triggered replay upload uses the maximum duration without padding");
  {
    const page = await new_replay_page();
    try {
      await set_padding(page, 1.0);
      await install_upload_spy(page);
      // In production RACE_STARTS carries the configured maximum duration.
      await emit(page, "RACE_STARTS 1000 2 50");
      assert.equal([1000], await timeout_delays(page));
      await run_timeout(page, 0);
      await page.waitForFunction(() => window.__uploads.length > 0, {timeout: 1000});

      const result = await upload_results(page);
      assert.equal(1, result.capture_count);
      assert.equal(1, result.stop_count);
      assert.equal([{root: 'TestHeat', size: 5}], result.uploads);
      // The maximum duration from the message, without the padding.
      assert.equal(1000, result.playback_length);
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

      // The RACE_STARTS timeout is pending but has not run.
      assert.equal([1000], await timeout_delays(page));
      assert.equal([], await playback_calls(page));
      const pending_timeout = await page.evaluate(() => {
        return window.__timeout_calls[0].id;
      });

      await emit(page, "REPLAY 500 5 25");
      assert.equal([max_length, max_length], await recording_length_calls(page));

      // REPLAY plays immediately and cancels the pending timeout, so the
      // RACE_STARTS playback cannot produce a second showing.
      assert.equal([{count: 5, rate: 25, duration: 500}], await playback_calls(page));
      assert.equal([pending_timeout], await cleared_timeouts(page));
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
      const pending_timeout = await page.evaluate(() => {
        return window.__timeout_calls[0].id;
      });

      await emit(page, "CANCEL");

      // CANCEL clears the pending timeout; playback must never happen.
      assert.equal([pending_timeout], await cleared_timeouts(page));
      assert.equal([], await playback_calls(page));
    } finally {
      await page.close();
    }
  }

  if (!debugging) {
    await browser.close();
  }
});
