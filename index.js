'use strict';

import http from 'http';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const HOST = '0.0.0.0';
const PORT = 8890;
const SECRET = 'yEeTVZEVpTzQvt2CRpMrduJXrLWxrLTrB2uim7xESGKGE4IpIzEbHiY3gzX20Jcm';
const MANAGE_URL = 'http://127.0.0.1:8889';
const WORLDS_DIR = '/var/games/minetest-server/.minetest/worlds';
const PORT_MIN = 30001;
const PORT_MAX = 30999;
const VIP_BASE = '192.168.0';
const VIP_MIN = 2;
const VIP_MAX = 254;
const STATE_FILE = '/home/darius/minetest-orchestrator/state.json';

// Track running servers: gameId -> { port, vip, process }
const servers = new Map();

function getUsedPorts() {
    return new Set([...servers.values()].map(s => s.port));
}

function getUsedVips() {
    return new Set([...servers.values()].map(s => s.vip));
}

function findFreePort() {
    const used = getUsedPorts();
    for (let p = PORT_MIN; p <= PORT_MAX; p++) {
        if (!used.has(p)) return p;
    }
    throw new Error('No free ports available');
}

function findFreeVip() {
    const used = getUsedVips();
    for (let i = VIP_MIN; i <= VIP_MAX; i++) {
        const vip = `${VIP_BASE}.${i}`;
        if (!used.has(vip)) return vip;
    }
    throw new Error('No free VIPs available');
}

function registerRoute(vip, port) {
    const url = `${MANAGE_URL}/add?vip=${vip}&ip=127.0.0.1&port=${port}`;
    execSync(`curl -s -X POST "${url}"`);
}

function unregisterRoute(vip) {
    const url = `${MANAGE_URL}/remove?vip=${vip}`;
    execSync(`curl -s -X POST "${url}"`);
}

function createWorld(gameId) {
    const worldPath = path.join(WORLDS_DIR, gameId);
    if (!fs.existsSync(worldPath)) {
        fs.mkdirSync(worldPath, { recursive: true });
    }
    const worldModsPath = path.join(worldPath, 'worldmods');
    if (!fs.existsSync(worldModsPath)) {
        fs.mkdirSync(worldModsPath, { recursive: true });
    }
    const modLink = path.join(worldModsPath, 'plextoria_core');
    if (!fs.existsSync(modLink)) {
        fs.symlinkSync('/var/games/minetest-server/.minetest/mods/plextoria_core', modLink);
    }
    return worldPath;
}

function startServer(gameId, worldPath, port) {
    const proc = spawn('/usr/lib/minetest/minetestserver', [
        '--world', worldPath,
        '--port', String(port),
        '--config', '/etc/minetest/minetest.conf',
        '--logfile', `/home/darius/minetest-orchestrator/logs/${gameId}.log`,
    ], {
        detached: true,
        stdio: 'ignore',
    });

    proc.on('exit', (code) => {
        console.log(`[orchestrator] Server ${gameId} exited with code ${code}`);
        const entry = servers.get(gameId);
        if (entry) {
            unregisterRoute(entry.vip);
            servers.delete(gameId);
            saveState();
        }
    });
    proc.unref();
    return proc;
}

function stopServer(gameId) {
    return new Promise((resolve) => {
        const entry = servers.get(gameId);
        if (!entry) return resolve();

        const { vip, process: proc } = entry;

        const onExit = () => {
            unregisterRoute(vip);
            servers.delete(gameId);
            saveState();
            console.log(`[orchestrator] Stopped ${gameId}`);
            resolve();
        };

        if (typeof proc.on === 'function') {
            proc.once('exit', onExit);
        } else {
            // Restored process tracked by PID only -- poll until it's gone
            const interval = setInterval(() => {
                try {
                    process.kill(proc.pid, 0);
                } catch {
                    clearInterval(interval);
                    unregisterRoute(vip);
                    servers.delete(gameId);
                    saveState();
                    console.log(`[orchestrator] Stopped ${gameId}`);
                    resolve();
                }
            }, 200);
        }

        proc.kill('SIGTERM');
    });
}

function saveState() {
    const state = [];
    for (const [gameId, { port, vip, process: proc }] of servers) {
        state.push({ gameId, port, vip, pid: proc.pid });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function loadState() {
    if (!fs.existsSync(STATE_FILE)) return;
    try {
        const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        for (const { gameId, port, vip, pid } of state) {
            try {
                process.kill(pid, 0);
                servers.set(gameId, { port, vip, process: { pid, kill: (sig) => process.kill(pid, sig || 'SIGTERM') } });
                registerRoute(vip, port);
                console.log(`[orchestrator] Restored ${gameId} on ${vip}:${port} (pid ${pid})`);
            } catch {
                console.log(`[orchestrator] ${gameId} (pid ${pid}) is no longer running, skipping`);
            }
        }
    } catch (err) {
        console.error('[orchestrator] Failed to load state:', err);
    }
}

function jsonResponse(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${HOST}`);

    if (req.headers['x-orchestrator-secret'] !== SECRET) {
        res.writeHead(401);
        res.end('Unauthorized');
        return;
    }

    // POST /start?gameId=abc123
    if (req.method === 'POST' && url.pathname === '/start') {
        const gameId = url.searchParams.get('gameId');
        if (!gameId || !/^[a-zA-Z0-9_-]+$/.test(gameId)) {
            return jsonResponse(res, 400, { error: 'Invalid or missing gameId' });
        }
        if (servers.has(gameId)) {
            const { vip, port } = servers.get(gameId);
            return jsonResponse(res, 200, { gameId, vip, port });
        }
        try {
            const port = findFreePort();
            const vip = findFreeVip();
            const worldPath = createWorld(gameId);
            const proc = startServer(gameId, worldPath, port);
            servers.set(gameId, { port, vip, process: proc });
            registerRoute(vip, port);
            saveState();
            console.log(`[orchestrator] Started ${gameId} on ${vip}:${port}`);
            return jsonResponse(res, 200, { gameId, vip, port });
        } catch (err) {
            console.error(`[orchestrator] Failed to start ${gameId}:`, err);
            return jsonResponse(res, 500, { error: err.message });
        }

    // POST /stop?gameId=abc123
    } else if (req.method === 'POST' && url.pathname === '/stop') {
        const gameId = url.searchParams.get('gameId');
        if (!gameId || !servers.has(gameId)) {
            return jsonResponse(res, 404, { error: 'Server not found' });
        }
        stopServer(gameId).then(() => {
            jsonResponse(res, 200, { ok: true });
        });

    // GET /status
    } else if (req.method === 'GET' && url.pathname === '/status') {
        const list = [];
        for (const [gameId, { port, vip }] of servers) {
            list.push({ gameId, vip, port });
        }
        return jsonResponse(res, 200, list);

    } else {
        return jsonResponse(res, 404, { error: 'Not found' });
    }
});

loadState();
server.listen(PORT, HOST, () => {
    console.log(`[orchestrator] Listening on ${HOST}:${PORT}`);
});
