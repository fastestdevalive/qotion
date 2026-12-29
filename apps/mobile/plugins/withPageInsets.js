// CommonJS because Expo loads config plugins with `require` and no TypeScript step.
/* eslint-disable @typescript-eslint/no-require-imports */
const { withMainActivity } = require("expo/config-plugins");

const MARK = "// Qotion: page insets";
const AFTER = "super.onCreate(null)";

// The app pads around the page for the system bars. Newer Android web views also report the bars to the
// page as safe-area-inset-*, and the page would leave the same space again. Zero them on the way down;
// consuming them instead would leave the page with stale values when they change.
const CODE = `
    ${MARK}
    androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { _, insets ->
      val bars = androidx.core.view.WindowInsetsCompat.Type.systemBars() or
        androidx.core.view.WindowInsetsCompat.Type.displayCutout()
      androidx.core.view.WindowInsetsCompat.Builder(insets)
        .setInsets(bars, androidx.core.graphics.Insets.NONE)
        .build()
    }`;

module.exports = function withPageInsets(config) {
  return withMainActivity(config, (mod) => {
    const source = mod.modResults.contents;
    if (source.includes(MARK)) return mod;
    if (!source.includes(AFTER)) throw new Error(`withPageInsets: "${AFTER}" is missing from MainActivity`);
    mod.modResults.contents = source.replace(AFTER, AFTER + CODE);
    return mod;
  });
};
