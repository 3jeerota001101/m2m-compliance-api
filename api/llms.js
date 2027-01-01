const { serveDiscovery } = require('../lib/discovery');

module.exports = async (req, res) => serveDiscovery('llms', req, res);
