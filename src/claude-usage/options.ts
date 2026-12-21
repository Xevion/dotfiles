/** Flags set once from the command line before any command runs. */
export const options = {
  verbose: false,
  // Default is the dedicated GET /api/oauth/usage endpoint. Legacy falls back to the
  // original approach (a throwaway 1-token POST /v1/messages probe read for its rate-limit
  // headers), kept around for comparison and fallback.
  legacy: false,
};
