const fs = require('fs');
const path = require('path');

/**
 * Extends app.json. google-services.json (from Firebase console) is only referenced when it exists, so the
 * app still builds without push notifications. On EAS, provide it as a file variable: GOOGLE_SERVICES_JSON.
 */
module.exports = ({ config }) => {
  const file = process.env.GOOGLE_SERVICES_JSON || './google-services.json';
  if (!fs.existsSync(path.resolve(__dirname, file))) return config;
  return { ...config, android: { ...config.android, googleServicesFile: file } };
};
