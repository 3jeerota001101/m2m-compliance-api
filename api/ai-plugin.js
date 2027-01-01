const { serveDiscovery } = require('../lib/discovery');

module.exports = async (req, res) => serveDiscovery('plugin', req, res);
