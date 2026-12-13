require('dotenv').config();
const assert = require('assert');
const fetch = require('node-fetch');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

async function startServer(port, extraEnv = {}) {
    const env = { ...process.env, PORT: String(port), ...extraEnv };
    const srv = spawn('node', ['index.js'], { cwd: process.cwd(), env });
    // Wait until server responds
    for (let i = 0; i < 30; i++) {
        try {
            const r = await fetch(`http://localhost:${port}/api/kofi-stats`);
            if (r.ok) return srv;
        } catch { }
        await new Promise(r => setTimeout(r, 200));
    }
    srv.kill();
    throw new Error(`Server on port ${port} failed to start`);
}

async function runDonationTests() {
    console.log('====================================================');
    console.log('       STREAILER DONATION SYSTEM TEST SUITE         ');
    console.log('====================================================\n');

    const tmpDb = path.join(os.tmpdir(), `streailer-donations-${Date.now()}.json`);

    // 1. Test under-cap mode (current = 10 < 22) with local store
    console.log('👉 TEST 1: Pages, QR, Under-Cap First Stream, /free/ mode & Webhook');
    const port1 = 7097;
    const srv1 = await startServer(port1, {
        KOFI_STATS_UPSTREAM_URL: 'local',
        KOFI_INITIAL_AMOUNT: '10',
        KOFI_MONTHLY_GOAL: '23',
        KOFI_HIDE_THRESHOLD: '22',
        KOFI_VERIFICATION_TOKEN: 'test-token-123',
        DONATION_DB_PATH: tmpDb,
    });

    try {
        // 1a. Configure page contains kofiCard banner and link to /donation.html
        const cfgRes = await fetch(`http://localhost:${port1}/configure`);
        assert.strictEqual(cfgRes.status, 200);
        const cfgHtml = await cfgRes.text();
        assert.ok(cfgHtml.includes('id="kofiCard"'), 'configure.html should include #kofiCard');
        assert.ok(cfgHtml.includes('/donation.html'), 'configure.html should link to /donation.html');
        assert.ok(!cfgHtml.includes('ko-fi.com/prisonmike8899'), 'Old ko-fi link should be replaced');
        console.log('  ✅ PASS: /configure serves #kofiCard banner and /donation.html link');

        // 1b. /donation.html returns 200 and Streailer branding
        const donRes = await fetch(`http://localhost:${port1}/donation.html`);
        assert.strictEqual(donRes.status, 200);
        const donHtml = await donRes.text();
        assert.ok(donHtml.includes('Streailer'), 'donation.html should be Streailer branded');
        assert.ok(donHtml.includes('/paypal-qr.png'), 'donation.html should reference /paypal-qr.png');
        assert.ok(donHtml.includes('https://rb.gy/1ly9g3'), 'donation.html should reference PayPal URL');
        console.log('  ✅ PASS: /donation.html returns 200 with Streailer branding');

        // 1c. /paypal-qr.png returns 200 image/png
        const qrRes = await fetch(`http://localhost:${port1}/paypal-qr.png`);
        assert.strictEqual(qrRes.status, 200);
        assert.ok((qrRes.headers.get('content-type') || '').includes('image/png'), 'QR should be PNG');
        console.log('  ✅ PASS: /paypal-qr.png serves image/png');

        // 1d. /api/kofi-stats returns current = 10
        const statsRes = await fetch(`http://localhost:${port1}/api/kofi-stats`);
        assert.strictEqual(statsRes.status, 200);
        const stats = await statsRes.json();
        assert.strictEqual(stats.current, 10);
        assert.strictEqual(stats.goal, 23);
        assert.strictEqual(stats.hide_threshold, 22);
        console.log('  ✅ PASS: /api/kofi-stats returns current=10, goal=23, hide_threshold=22');

        // 1e. Normal stream (Italian default) has ⏳ DONAZIONE as streams[0]
        const sItRes = await fetch(`http://localhost:${port1}/stream/movie/tt1375666.json`);
        const sIt = await sItRes.json();
        assert.ok(sIt.streams.length >= 2, 'Should have donation stream + trailer stream');
        assert.strictEqual(sIt.streams[0].name, '⏳ DONAZIONE');
        assert.strictEqual(sIt.streams[0].externalUrl, `http://localhost:${port1}/donation.html`);
        assert.ok(sIt.streams[0].title.includes('10/23€'), `Unexpected title: ${sIt.streams[0].title}`);
        assert.strictEqual(sIt.streams[1].ytId, 'BV7z0I90MJk');
        console.log('  ✅ PASS: Italian stream prepends ⏳ DONAZIONE -> /donation.html');

        // 1f. Configured stream (en-US) has ⏳ DONATION as streams[0] with ?lang=en
        const sEnRes = await fetch(`http://localhost:${port1}/lang=en-US/stream/movie/tt1375666.json`);
        const sEn = await sEnRes.json();
        assert.ok(sEn.streams.length >= 2);
        assert.strictEqual(sEn.streams[0].name, '⏳ DONATION');
        assert.strictEqual(sEn.streams[0].externalUrl, `http://localhost:${port1}/donation.html?lang=en`);
        console.log('  ✅ PASS: English stream prepends ⏳ DONATION -> /donation.html?lang=en');

        // 1g. /free/ prefix hides donation stream (both unconfigured and configured)
        const f1Res = await fetch(`http://localhost:${port1}/free/stream/movie/tt1375666.json`);
        const f1 = await f1Res.json();
        assert.ok(f1.streams.length >= 1);
        assert.ok(!f1.streams.some(s => /DONAZION|DONATION/i.test(s.name)), '/free/ must hide donation stream');

        const f2Res = await fetch(`http://localhost:${port1}/lang=en-US/free/stream/movie/tt1375666.json`);
        const f2 = await f2Res.json();
        assert.ok(f2.streams.length >= 1);
        assert.ok(!f2.streams.some(s => /DONAZION|DONATION/i.test(s.name)), '/lang=en-US/free/ must hide donation stream');
        console.log('  ✅ PASS: /free/ URL prefix removes donation stream');

        // 1h. Webhook rejects invalid token (403)
        const badWh = await fetch(`http://localhost:${port1}/api/kofi-webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ verification_token: 'wrong', amount: 15 }),
        });
        assert.strictEqual(badWh.status, 403);
        console.log('  ✅ PASS: Webhook rejects invalid verification_token with 403');

        // 1i. Webhook accepts valid token (200) and pushes total >= 22, auto-hiding stream
        const goodWh = await fetch(`http://localhost:${port1}/api/kofi-webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'data=' + encodeURIComponent(JSON.stringify({
                verification_token: 'test-token-123',
                message_id: 'msg-test-1',
                amount: '15.00',
                currency: 'EUR',
                from_name: 'Tester',
                timestamp: new Date().toISOString().slice(0, 19).replace('T', ' '),
            })),
        });
        assert.strictEqual(goodWh.status, 200);

        const statsAfterRes = await fetch(`http://localhost:${port1}/api/kofi-stats`);
        const statsAfter = await statsAfterRes.json();
        assert.strictEqual(statsAfter.current, 25);

        const sAfterRes = await fetch(`http://localhost:${port1}/stream/movie/tt1375666.json`);
        const sAfter = await sAfterRes.json();
        assert.ok(!sAfter.streams.some(s => /DONAZION|DONATION/i.test(s.name)), 'Stream must auto-hide when current >= hide_threshold');
        assert.strictEqual(sAfter.streams[0].ytId, 'BV7z0I90MJk');
        console.log('  ✅ PASS: Valid webhook updates total (25€ >= 22€) and auto-hides donation stream');
    } finally {
        srv1.kill();
        try { fs.unlinkSync(tmpDb); } catch { }
    }

    // 2. Test live upstream sync with ToastFlix
    console.log('\n👉 TEST 2: Live Upstream Sync (toastflix.stremio-italia.eu)');
    const port2 = 7096;
    const srv2 = await startServer(port2, {
        KOFI_STATS_UPSTREAM_URL: 'https://toastflix.stremio-italia.eu/api/kofi-stats',
    });

    try {
        const upRes = await fetch(`http://localhost:${port2}/api/kofi-stats`);
        assert.strictEqual(upRes.status, 200);
        const upStats = await upRes.json();
        console.log('  Live upstream stats:', JSON.stringify(upStats));
        assert.strictEqual(upStats.goal, 23);
        assert.strictEqual(typeof upStats.current, 'number');
        console.log('  ✅ PASS: Upstream sync works with ToastFlix');
    } finally {
        srv2.kill();
    }

    console.log('\n====================================================');
    console.log('RESULT: All donation system tests passed! 🚀');
    console.log('====================================================\n');
}

runDonationTests().catch(err => {
    console.error('\nDonation test suite failed:', err);
    process.exit(1);
});
