// Waits until a brand-new hostname exists in public DNS. Phones that look it up
// too early remember "not found" for a while, so the QR code shouldn't show yet.
// Usually this takes seconds, but Cloudflare sometimes needs several minutes.

const dns = require('dns').promises;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// True or false, or throws if there's no telling (e.g. the network blocks DNS).
// Asks the domain's own nameservers. Asking a shared resolver (the router,
// 1.1.1.1…) too early would make it cache "not found" for everyone using it.
async function inPublicDns(hostname) {
  const names = await dns.resolveNs(hostname.split('.').slice(-2).join('.'));
  const servers = await Promise.all(names.map((name) => dns.resolve4(name)));
  const found = await Promise.all(servers.map(async (addresses) => {
    const resolver = new dns.Resolver({ timeout: 2000, tries: 1 });
    resolver.setServers(addresses);
    try {
      return (await resolver.resolve4(hostname)).length > 0;
    } catch (e) {
      if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') return false;
      throw e;
    }
  }));
  return found.every(Boolean);
}

// Resolves to true once the lookup has worked twice in a row. Keeps waiting as
// long as the answer is a clear "not yet". Resolves to false if `stopped()`, or
// if there has been no clear answer at all for `giveUpAfter` ms.
async function waitForDns(hostname, {
  giveUpAfter = 45000, every = 2000, stopped = () => false, check = inPublicDns,
} = {}) {
  let streak = 0;
  let lastAnswer = Date.now();
  while (!stopped() && Date.now() - lastAnswer < giveUpAfter) {
    try {
      streak = await check(hostname) ? streak + 1 : 0;
      lastAnswer = Date.now();
    } catch { streak = 0; }
    if (streak === 2) return true;
    await sleep(every);
  }
  return false;
}

module.exports = { waitForDns };
