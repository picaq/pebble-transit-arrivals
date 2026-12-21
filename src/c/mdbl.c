#include <pebble.h>

int main(void) {
  Window *w = window_create();
  window_stack_push(w, true);

  // Give the XS VM explicit heap sizes. The firmware default is a single
  // 32 KB arena shared by stack + slots + chunks, and the compiled mod
  // archive (mc.xsa bytecode, ~13 KB for this app) is loaded into that same
  // arena — measured 2026-07-07: the app booted with ~3 KB of free heap and
  // died "Alloy: Fatal Error / memory full" on the first allocation burst
  // (docs/WATCH-DEBUGGING-PLAYBOOK.md §B).
  //
  // Semantics (firmware src/fw/applib/moddable/moddable.c): if any of
  // stack/slot/chunk is nonzero, ALL THREE must be nonzero — otherwise the
  // machine is silently never created and the app exits at launch. stack and
  // slot are bytes (converted to xsSlot counts); chunk is bytes. When the sum
  // exceeds the 32 KB arena, the heaps are allocated separately from the app
  // heap (~122 KB total on emery) with growth disabled — so size generously.
  ModdableCreationRecord cr = {
    .recordSize = sizeof(cr),
    // Sizes below are set from MEASURED hardware instrumentation (§F), not
    // guessed. Capture of 2026-08-17, offline/pin build, idle on arrivals:
    //   stack  288 used of 8192, peak 2,848 across a rows parse
    //   slot   32,240 used of 32,752  ← 512 B free, permanently
    //   chunk  13,332 used of 32,768, peak 31,260 across a rows parse
    // The pools are allocated at these exact sizes with growth DISABLED, so a
    // pool at its ceiling is at its ceiling for good: slot was the wall, and
    // it is the pool that holds the retained rows, the arrivals, and the
    // program structure itself.
    .stack = 6 * 1024,   // XS stack — 2 KB returned; 3.1 KB over the measured peak
    .slot = 38 * 1024,   // JS objects — the wall; +6 KB, of which 2 KB is the stack's
    .chunk = 32 * 1024,  // strings/buffers/bytecode (~13 KB is the code itself)
    // Sum 76 KB, up from 72 KB. The heaps come out of the ~122 KB emery app
    // heap, which the same capture showed with only 10,252 B unclaimed — so
    // this spends 4 KB of that and leaves ~6 KB. If a future bump is rejected
    // the failure is loud: moddable_createMachine ignores a record it cannot
    // satisfy and the app exits straight to the watchface at launch with no
    // error (playbook §B). Re-measure with §F after every change here.
    // Memory instrumentation streams via `pebble logs --phone <IP>`; the
    // firmware disables it automatically when no log listener is attached.
    .flags = kModdableCreationFlagLogInstrumentation
#ifdef PBL_DEBUG
             // Built with `pebble build --debug`: enable the xsbug debugger.
             | kModdableCreationFlagDebug
#endif
  };
  moddable_createMachine(&cr);

  window_destroy(w);
}
