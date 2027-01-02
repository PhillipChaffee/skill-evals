// Splits a text into its lines.
function parse(text) {
  return text.split("\n").slice(0, -1);
}

module.exports = { parse };
