// The settings of the client, from the environment.
const timeoutSeconds = Number(process.env.TIMEOUT_SECONDS) || 0;

module.exports = { timeoutSeconds };
