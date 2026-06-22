'use strict';

import http from 'http';
import https from 'https';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';

const HOST = '0.0.0.0';
const PORT = 8890;
const SECRET = 'yEeTVZEVpTzQvt2CRpMrduJXrLWxrLTrB2uim7xESGKGE4IpIzEbHiY3gzX20Jcm';
const INTERNAL_SECRET = 'plex_int_KJ8mNqR2vX4wZpT6yHsA9bLcDgEuFj3k';
const MANAGE_URL = 'http://127.0.0.1:8889';
const WORLDS_DIR = '/var/games/minetest-server/.minetest/worlds';
const GAMES_DIR = '/var/games/minetest-server/.minetest/games';
const GAME_MAP_FILE = '/home/darius/minetest-orchestrator/game-folder-map.json';

function loadGameMap() {
    try {
        if (fs.existsSync(GAME_MAP_FILE)) {
            return JSON.parse(fs.readFileSync(GAME_MAP_FILE, 'utf8'));
        }
    } catch (err) {
        console.warn('[orchestrator] Could not read game folder map:', err.message);
    }
    return {};
}

function saveGameMap(map) {
    try {
        fs.writeFileSync(GAME_MAP_FILE, JSON.stringify(map, null, 2));
    } catch (err) {
        console.warn('[orchestrator] Could not write game folder map:', err.message);
    }
}

function resolveGameFolder(cdbPackage) {
    const map = loadGameMap();
    if (map[cdbPackage]) return map[cdbPackage];
    // Fallback for ContentDB games where the slug name matches the folder
    return cdbPackage.split('/')[1] ?? 'minetest_game';
}
const MOD_TEXTURES_DIR = '/var/games/minetest-server/.minetest/mods/plextoria_core/textures';
const PORT_MIN = 30001;
const PORT_MAX = 30999;
const VIP_BASE = '192.168.0';
const VIP_MIN = 2;
const VIP_MAX = 254;
const STATE_FILE = '/home/darius/minetest-orchestrator/state.json';
const LOGS_DIR = '/home/darius/minetest-orchestrator/logs';
const WEB_BASE = 'https://plextoria.com';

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

function createWorld(gameId, gameFolderName = 'minetest_game') {
    const worldPath = path.join(WORLDS_DIR, gameId);
    if (!fs.existsSync(worldPath)) {
        fs.mkdirSync(worldPath, { recursive: true });
    }
    const worldMtPath = path.join(worldPath, 'world.mt');
    if (!fs.existsSync(worldMtPath)) {
        fs.writeFileSync(worldMtPath, [
            `gameid = ${gameFolderName}`,
            `world_name = ${gameId}`,
            'backend = sqlite3',
            'player_backend = sqlite3',
            'auth_backend = sqlite3',
            'mg_name = v7',
            'enable_damage = true',
            'enable_pvp = true',
            'creative_mode = false',
        ].join('\n') + '\n');
    }
    const worldModsPath = path.join(worldPath, 'worldmods');
    if (!fs.existsSync(worldModsPath)) {
        fs.mkdirSync(worldModsPath, { recursive: true });
    }
    const modLink = path.join(worldModsPath, 'plextoria_core');
    if (!fs.existsSync(modLink)) {
        fs.symlinkSync('/var/games/minetest-server/.minetest/mods/plextoria_core', modLink);
    }
    const worldeditLink = path.join(worldModsPath, 'worldedit');
    if (!fs.existsSync(worldeditLink)) {
        fs.symlinkSync('/var/games/minetest-server/.minetest/mods/plextoria_core/vendor/worldedit/worldedit', worldeditLink);
    }
    const worldeditCommandsLink = path.join(worldModsPath, 'worldedit_commands');
    if (!fs.existsSync(worldeditCommandsLink)) {
        fs.symlinkSync('/var/games/minetest-server/.minetest/mods/plextoria_core/vendor/worldedit/worldedit_commands', worldeditCommandsLink);
    }
    const mobsLink = path.join(worldModsPath, 'mobs');
    if (!fs.existsSync(mobsLink)) {
        fs.symlinkSync('/var/games/minetest-server/.minetest/mods/plextoria_core/vendor/mobs', mobsLink);
    }
    const mobsAnimalLink = path.join(worldModsPath, 'mobs_animal');
    if (!fs.existsSync(mobsAnimalLink)) {
        fs.symlinkSync('/var/games/minetest-server/.minetest/mods/plextoria_core/vendor/mobs_animal', mobsAnimalLink);
    }
    return worldPath;
}

function generateRuntimeConf(worldPath) {
    const globalConf = fs.existsSync('/etc/minetest/minetest.conf')
        ? fs.readFileSync('/etc/minetest/minetest.conf', 'utf8')
        : '';
    const overridesPath = path.join(worldPath, 'world_overrides.conf');
    const overrides = fs.existsSync(overridesPath)
        ? fs.readFileSync(overridesPath, 'utf8')
        : '';
    const worldMtPath = path.join(worldPath, 'world.mt');
    const worldMt = fs.existsSync(worldMtPath)
        ? fs.readFileSync(worldMtPath, 'utf8')
        : '';
    const WORLD_MT_KEYS = ['creative_mode', 'enable_pvp', 'enable_damage', 'mg_name', 'gameid'];
    let merged = globalConf;
    const applyConf = (source) => {
        for (const line of source.split('\n')) {
            const m = line.match(/^(\w+)\s*=\s*(.+)$/);
            if (!m) continue;
            const [, key, value] = m;
            const keyRe = new RegExp(`^${key}\\s*=.*$`, 'm');
            if (keyRe.test(merged)) {
                merged = merged.replace(keyRe, `${key} = ${value.trim()}`);
            } else {
                merged += `\n${key} = ${value.trim()}\n`;
            }
        }
    };
    applyConf(overrides);
    for (const line of worldMt.split('\n')) {
        const m = line.match(/^(\w+)\s*=\s*(.+)$/);
        if (!m) continue;
        const [, key, value] = m;
        if (!WORLD_MT_KEYS.includes(key)) continue;
        const keyRe = new RegExp(`^${key}\\s*=.*$`, 'm');
        if (keyRe.test(merged)) {
            merged = merged.replace(keyRe, `${key} = ${value.trim()}`);
        } else {
            merged += `\n${key} = ${value.trim()}\n`;
        }
    }
    // Ensure Minetest knows where to find user-installed games
    const gamePathEntry = 'game_path = /var/games/minetest-server/.minetest/games';
    if (!merged.includes('game_path')) {
        merged += `\n${gamePathEntry}\n`;
    }
    const runtimeConfPath = path.join(worldPath, 'world_runtime.conf');
    fs.writeFileSync(runtimeConfPath, merged);
    return runtimeConfPath;
}

function startServer(gameId, worldPath, port, gameFolderName = 'minetest_game') {
    const logPath = path.join(LOGS_DIR, `${gameId}.log`);
    const runtimeConfPath = generateRuntimeConf(worldPath);
    const proc = spawn('/usr/lib/minetest/minetestserver', [
        '--world', worldPath,
        '--gameid', gameFolderName,
        '--port', String(port),
        '--config', runtimeConfPath,
        '--logfile', logPath,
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

function waitForServerReady(logPath, timeout = 30000) {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const interval = setInterval(() => {
            try {
                const content = fs.readFileSync(logPath, 'utf8');
                if (content.includes('listening on')) {
                    clearInterval(interval);
                    resolve();
                    return;
                }
            } catch {
                // Log not yet created, keep polling
            }
            if (Date.now() - start > timeout) {
                clearInterval(interval);
                reject(new Error('Server did not become ready within 30 seconds'));
            }
        }, 500);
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

function fetchAndSaveSkin(userId, username) {
    return new Promise((resolve, reject) => {
        const url = `${WEB_BASE}/api/skins/${userId}`;
        https.get(url, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`Skin fetch failed with status ${res.statusCode}`));
            }
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                const destPath = path.join(MOD_TEXTURES_DIR, `player_${username}.png`);
                fs.writeFile(destPath, buf, (err) => {
                    if (err) return reject(err);
                    console.log(`[orchestrator] Saved skin for ${username} (${buf.length} bytes)`);
                    resolve(destPath);
                });
            });
        }).on('error', reject);
    });
}

async function preloadAllSkins() {
    console.log('[orchestrator] Preloading all skins...');
    try {
        const data = await new Promise((resolve, reject) => {
            const req = https.request(`${WEB_BASE}/api/internal/skins/all`, {
                method: 'GET',
                headers: { 'x-plextoria-secret': INTERNAL_SECRET },
            }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`skins/all returned ${res.statusCode}`));
                }
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
                    catch (e) { reject(e); }
                });
            });
            req.on('error', reject);
            req.end();
        });

        const users = data.users ?? [];
        console.log(`[orchestrator] Fetching skins for ${users.length} users...`);

        for (const user of users) {
            if (!user.id || !user.username) continue;
            if (!/^[a-zA-Z0-9_-]+$/.test(user.username)) continue;
            try {
                await fetchAndSaveSkin(user.id, user.username);
            } catch (err) {
                console.error(`[orchestrator] Skin preload failed for ${user.username}:`, err.message);
            }
            await new Promise(r => setTimeout(r, 50));
        }

        console.log(`[orchestrator] Skin preload complete (${users.length} users)`);
    } catch (err) {
        console.error('[orchestrator] Skin preload failed:', err.message);
    }
}

async function syncWorldMods(gameId, worldPath) {
    const worldModsPath = path.join(worldPath, 'worldmods');

    let mods = [];
    try {
        const data = await new Promise((resolve, reject) => {
            const req = https.request(`${WEB_BASE}/api/internal/worlds/${gameId}/mods`, {
                method: 'GET',
                headers: { 'x-plextoria-secret': INTERNAL_SECRET },
            }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`mods list returned ${res.statusCode}`));
                }
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
                    catch (e) { reject(e); }
                });
            });
            req.on('error', reject);
            req.end();
        });
        mods = data.mods ?? [];
    } catch (err) {
        console.error(`[orchestrator] Failed to fetch mod list for ${gameId}:`, err.message);
        return;
    }

    const deliveredNames = new Set(mods.map(m => m.deliveredName));
    try {
        const existing = fs.readdirSync(worldModsPath);
        for (const entry of existing) {
            if (entry.startsWith('user_') && !deliveredNames.has(entry)) {
                fs.rmSync(path.join(worldModsPath, entry), { recursive: true, force: true });
                console.log(`[orchestrator] Removed stale mod ${entry} from ${gameId}`);
            }
        }
    } catch (err) {
        console.error(`[orchestrator] Failed to clean stale mods for ${gameId}:`, err.message);
    }

    for (const mod of mods) {
        const destDir = path.join(worldModsPath, mod.deliveredName);
        try {
            const zipBuffer = await new Promise((resolve, reject) => {
                const req = https.request(
                    `${WEB_BASE}/api/internal/worlds/${gameId}/mods/${mod.id}/download`,
                    {
                        method: 'GET',
                        headers: { 'x-plextoria-secret': INTERNAL_SECRET },
                    },
                    (res) => {
                        if (res.statusCode !== 200) {
                            res.resume();
                            return reject(new Error(`mod download returned ${res.statusCode}`));
                        }
                        const chunks = [];
                        res.on('data', chunk => chunks.push(chunk));
                        res.on('end', () => resolve(Buffer.concat(chunks)));
                    }
                );
                req.on('error', reject);
                req.end();
            });

            fs.rmSync(destDir, { recursive: true, force: true });
            fs.mkdirSync(destDir, { recursive: true });
            const zip = new AdmZip(zipBuffer);
            zip.extractAllTo(destDir, true);
            console.log(`[orchestrator] Deployed mod ${mod.deliveredName} for ${gameId}`);
        } catch (err) {
            console.error(`[orchestrator] Failed to deploy mod ${mod.name} for ${gameId}:`, err.message);
        }
    }

    if (mods.length > 0) {
        console.log(`[orchestrator] Mod sync complete for ${gameId} (${mods.length} mod${mods.length === 1 ? '' : 's'})`);
    }
}

function validateCustomUrl(raw) {
    let parsed;
    try {
        parsed = new URL(String(raw).trim());
    } catch {
        throw new Error('customDownloadUrl is not a valid URL');
    }
    if (parsed.protocol !== 'https:') {
        throw new Error('customDownloadUrl must use https');
    }
    const allowedHosts = ['github.com', 'raw.githubusercontent.com'];
    if (!allowedHosts.includes(parsed.hostname)) {
        throw new Error(`customDownloadUrl host must be one of: ${allowedHosts.join(', ')}`);
    }
    if (!parsed.pathname.startsWith('/Gameclusters/')) {
        throw new Error('customDownloadUrl path must start with /Gameclusters/');
    }
    if (!parsed.pathname.toLowerCase().endsWith('.zip')) {
        throw new Error('customDownloadUrl must point to a .zip file');
    }
    return parsed.toString();
}

async function installGame(cdbPackage, customDownloadUrl) {
    const [author, name] = cdbPackage.split('/');
    let downloadUrl;
    if (customDownloadUrl) {
        downloadUrl = validateCustomUrl(customDownloadUrl);
        console.log(`[orchestrator] Downloading game ${cdbPackage} from custom URL ${downloadUrl}...`);
    } else {
        downloadUrl = `https://content.luanti.org/packages/${author}/${name}/download/`;
        console.log(`[orchestrator] Downloading game ${cdbPackage} from ContentDB...`);
    }

    const zipBuffer = await new Promise((resolve, reject) => {
        const follow = (url, redirects = 0) => {
            if (redirects > 5) return reject(new Error('Too many redirects'));
            const mod = url.startsWith('https') ? https : http;
            mod.get(url, (res) => {
                if (res.statusCode === 301 || res.statusCode === 302) {
                    res.resume();
                    let next = res.headers.location;
                    if (next && next.startsWith('/')) {
                        next = 'https://content.luanti.org' + next;
                    }
                    return follow(next, redirects + 1);
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`Download failed with status ${res.statusCode}`));
                }
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => resolve(Buffer.concat(chunks)));
            }).on('error', reject);
        };
        follow(downloadUrl);
    });

    const zip = new AdmZip(zipBuffer);
    const entries = zip.getEntries();

    // Find the top-level directory name in the zip -- that becomes the game folder name
    const topDirs = new Set();
    for (const entry of entries) {
        const parts = entry.entryName.split('/');
        if (parts[0]) topDirs.add(parts[0]);
    }
    if (topDirs.size !== 1) {
        throw new Error(`Expected exactly one top-level directory in zip, found: ${[...topDirs].join(', ')}`);
    }
    const gameFolderName = [...topDirs][0];
    const destPath = path.join(GAMES_DIR, gameFolderName);

    if (fs.existsSync(destPath)) {
        console.log(`[orchestrator] Game ${gameFolderName} already installed, overwriting...`);
        fs.rmSync(destPath, { recursive: true, force: true });
    }

    fs.mkdirSync(destPath, { recursive: true });
    zip.extractAllTo(GAMES_DIR, true);
    // Symlink into system games directory so Minetest can find it
    const systemGamesDir = '/usr/share/games/minetest/games';
    const symlinkPath = path.join(systemGamesDir, gameFolderName);
    if (!fs.existsSync(symlinkPath)) {
        try {
            fs.symlinkSync(destPath, symlinkPath);
            console.log(`[orchestrator] Symlinked ${gameFolderName} into system games directory`);
        } catch (err) {
            console.warn(`[orchestrator] Could not symlink ${gameFolderName} into system games directory -- may need manual symlink:`, err.message);
        }
    }
    const gameMap = loadGameMap();
    gameMap[cdbPackage] = gameFolderName;
    saveGameMap(gameMap);
    console.log(`[orchestrator] Installed game ${cdbPackage} as ${gameFolderName}`);
    return gameFolderName;
}

function jsonResponse(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try { resolve(JSON.parse(body)); }
            catch { resolve({}); }
        });
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}`);

    if (req.headers['x-orchestrator-secret'] !== SECRET) {
        res.writeHead(401);
        res.end('Unauthorized');
        return;
    }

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
            const cdbPackage = url.searchParams.get('cdbPackage') ?? 'Luanti/minetest_game';
            const gameFolderName = resolveGameFolder(cdbPackage);
            const worldPath = createWorld(gameId, gameFolderName);
            await syncWorldMods(gameId, worldPath);
            const proc = startServer(gameId, worldPath, port, gameFolderName);
            servers.set(gameId, { port, vip, process: proc });
            registerRoute(vip, port);
            saveState();
            console.log(`[orchestrator] Started ${gameId} on ${vip}:${port}`);
            return jsonResponse(res, 200, { gameId, vip, port });
        } catch (err) {
            console.error(`[orchestrator] Failed to start ${gameId}:`, err);
            return jsonResponse(res, 500, { error: err.message });
        }

    } else if (req.method === 'POST' && url.pathname === '/stop') {
        const gameId = url.searchParams.get('gameId');
        if (!gameId || !servers.has(gameId)) {
            return jsonResponse(res, 404, { error: 'Server not found' });
        }
        stopServer(gameId).then(() => {
            jsonResponse(res, 200, { ok: true });
        });

    } else if (req.method === 'GET' && url.pathname === '/status') {
        const list = [];
        for (const [gameId, { port, vip }] of servers) {
            list.push({ gameId, vip, port });
        }
        return jsonResponse(res, 200, list);

    } else if (req.method === 'POST' && url.pathname === '/restart') {
        const gameId = url.searchParams.get('gameId');
        if (!gameId || !/^[a-zA-Z0-9_-]+$/.test(gameId)) {
            return jsonResponse(res, 400, { error: 'Invalid or missing gameId' });
        }
        try {
            if (servers.has(gameId)) {
                await stopServer(gameId);
            }
            const port = findFreePort();
            const vip = findFreeVip();
            const worldPath = createWorld(gameId);
            const logPath = path.join(LOGS_DIR, `${gameId}.log`);
            try { fs.writeFileSync(logPath, ''); } catch {}

            await preloadAllSkins();
            await syncWorldMods(gameId, worldPath);
            const restartGameid = (fs.existsSync(path.join(worldPath, 'world.mt')) ? fs.readFileSync(path.join(worldPath, 'world.mt'), 'utf8') : '').match(/^gameid\s*=\s*(.+)$/m)?.[1]?.trim() ?? 'minetest_game';
            const proc = startServer(gameId, worldPath, port, restartGameid);
            servers.set(gameId, { port, vip, process: proc });
            registerRoute(vip, port);
            saveState();
            await waitForServerReady(logPath, 30000);
            console.log(`[orchestrator] Restarted ${gameId} on ${vip}:${port}`);
            return jsonResponse(res, 200, { gameId, vip, port });
        } catch (err) {
            console.error(`[orchestrator] Failed to restart ${gameId}:`, err);
            return jsonResponse(res, 500, { error: err.message });
        }

    } else if (req.method === 'POST' && url.pathname === '/skin') {
        const body = await readBody(req);
        const { userId, username } = body;
        if (!userId || !username) {
            return jsonResponse(res, 400, { error: 'Missing userId or username' });
        }
        if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
            return jsonResponse(res, 400, { error: 'Invalid username' });
        }
        try {
            await fetchAndSaveSkin(userId, username);
            return jsonResponse(res, 200, { ok: true });
        } catch (err) {
            console.error(`[orchestrator] Skin fetch failed for ${username}:`, err);
            return jsonResponse(res, 500, { error: err.message });
        }

    } else if (req.method === 'GET' && url.pathname === '/world/config/get') {
        const gameId = url.searchParams.get('gameId');
        if (!gameId || !/^[a-zA-Z0-9_-]+$/.test(gameId)) {
            return jsonResponse(res, 400, { error: 'Invalid or missing gameId' });
        }
        const defaults = { creativeMode: false, pvp: true, damage: true, fallDamage: true, timeSpeed: 72, maxUsers: 15, defaultPrivs: 'interact, shout', visitorInteract: true, mapgen: 'TERRAIN' };
        const readConfKey = (content, key, defaultVal) => {
            const m = content.match(new RegExp(`^${key}\\s*=\\s*(.+)$`, 'm'));
            return m ? m[1].trim() : defaultVal;
        };
        const worldMtPath = path.join(WORLDS_DIR, gameId, 'world.mt');
        const overridesPath = path.join(WORLDS_DIR, gameId, 'world_overrides.conf');
        const worldMt = fs.existsSync(worldMtPath) ? fs.readFileSync(worldMtPath, 'utf8') : '';
        const overridesContent = fs.existsSync(overridesPath) ? fs.readFileSync(overridesPath, 'utf8') : '';
        if (!worldMt && !overridesContent) {
            return jsonResponse(res, 200, defaults);
        }
        const creativeMode = readConfKey(worldMt, 'creative_mode', 'false') === 'true';
        const pvp = readConfKey(worldMt, 'enable_pvp', 'true') === 'true';
        const damage = readConfKey(worldMt, 'enable_damage', 'true') === 'true';
        const mgName = readConfKey(worldMt, 'mg_name', 'flat');
        const mapgen = mgName === 'flat' ? 'FLAT' : 'TERRAIN';
        const timeSpeed = parseInt(readConfKey(overridesContent, 'time_speed', '72'), 10);
        const maxUsers = parseInt(readConfKey(overridesContent, 'max_users', '15'), 10);
        const defaultPrivs = readConfKey(overridesContent, 'default_privs', 'interact, shout');
        const visitorInteract = readConfKey(overridesContent, 'visitor_interact', 'true') !== 'false';
        const fallDamage = readConfKey(overridesContent, 'enable_fall_damage', 'true') !== 'false';
        return jsonResponse(res, 200, { creativeMode, pvp, damage, fallDamage, timeSpeed, maxUsers, defaultPrivs, visitorInteract, mapgen });

    } else if (req.method === 'POST' && url.pathname === '/world/config/set') {
        const gameId = url.searchParams.get('gameId');
        if (!gameId || !/^[a-zA-Z0-9_-]+$/.test(gameId)) {
            return jsonResponse(res, 400, { error: 'Invalid or missing gameId' });
        }
        const body = await readBody(req);
        const { creativeMode, pvp, damage, fallDamage, timeSpeed, maxUsers, defaultPrivs, visitorInteract, mapgen, worldCreator } = body;
        const ALLOWED_PRIVS = new Set(['interact', 'shout', 'fly', 'fast', 'noclip']);

        const worldMtUpdates = [];
        const overrideUpdates = [];

        if (creativeMode !== undefined) {
            if (typeof creativeMode !== 'boolean') return jsonResponse(res, 400, { error: 'creativeMode must be a boolean' });
            worldMtUpdates.push({ key: 'creative_mode', value: String(creativeMode) });
        }
        if (pvp !== undefined) {
            if (typeof pvp !== 'boolean') return jsonResponse(res, 400, { error: 'pvp must be a boolean' });
            worldMtUpdates.push({ key: 'enable_pvp', value: String(pvp) });
        }
        if (damage !== undefined) {
            if (typeof damage !== 'boolean') return jsonResponse(res, 400, { error: 'damage must be a boolean' });
            worldMtUpdates.push({ key: 'enable_damage', value: String(damage) });
        }
        if (mapgen !== undefined) {
            if (mapgen !== 'FLAT' && mapgen !== 'TERRAIN') return jsonResponse(res, 400, { error: 'mapgen must be FLAT or TERRAIN' });
            worldMtUpdates.push({ key: 'mg_name', value: mapgen === 'TERRAIN' ? 'v7' : 'flat' });
        }
        if (timeSpeed !== undefined) {
            if (!Number.isInteger(timeSpeed) || timeSpeed < 0) return jsonResponse(res, 400, { error: 'timeSpeed must be a non-negative integer' });
            overrideUpdates.push({ key: 'time_speed', value: String(timeSpeed) });
        }
        if (maxUsers !== undefined) {
            if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 100) return jsonResponse(res, 400, { error: 'maxUsers must be between 1 and 100' });
            overrideUpdates.push({ key: 'max_users', value: String(maxUsers) });
        }
        if (defaultPrivs !== undefined) {
            if (typeof defaultPrivs !== 'string') return jsonResponse(res, 400, { error: 'defaultPrivs must be a string' });
            const privList = defaultPrivs.split(',').map(p => p.trim()).filter(Boolean);
            if (!privList.includes('interact')) return jsonResponse(res, 400, { error: 'interact priv is required' });
            if (!privList.every(p => ALLOWED_PRIVS.has(p))) return jsonResponse(res, 400, { error: 'Invalid priv in defaultPrivs' });
            overrideUpdates.push({ key: 'default_privs', value: privList.join(', ') });
        }
        if (visitorInteract !== undefined) {
            if (typeof visitorInteract !== 'boolean') return jsonResponse(res, 400, { error: 'visitorInteract must be a boolean' });
            overrideUpdates.push({ key: 'visitor_interact', value: String(visitorInteract) });
        }
        if (fallDamage !== undefined) {
            if (typeof fallDamage !== 'boolean') return jsonResponse(res, 400, { error: 'fallDamage must be a boolean' });
            overrideUpdates.push({ key: 'enable_fall_damage', value: String(fallDamage) });
        }
        if (worldCreator !== undefined) {
            if (typeof worldCreator !== 'string' || !worldCreator.trim()) return jsonResponse(res, 400, { error: 'worldCreator must be a non-empty string' });
            overrideUpdates.push({ key: 'world_creator', value: worldCreator.trim() });
        }
        if (worldMtUpdates.length === 0 && overrideUpdates.length === 0) return jsonResponse(res, 400, { error: 'No valid settings provided' });

        // Initialise the world directory and world.mt with defaults if they don't exist yet.
        // createWorld is idempotent -- safe to call on every config/set.
        const worldPath = createWorld(gameId);
        const worldMtPath = path.join(worldPath, 'world.mt');

        const writeConfKey = (content, key, value) => {
            if (new RegExp(`^${key}\\s*=`, 'm').test(content)) {
                return content.replace(new RegExp(`^${key}\\s*=.*$`, 'm'), `${key} = ${value}`);
            }
            return content + `\n${key} = ${value}\n`;
        };

        if (worldMtUpdates.length > 0) {
            let worldMt = fs.readFileSync(worldMtPath, 'utf8');
            for (const { key, value } of worldMtUpdates) {
                worldMt = writeConfKey(worldMt, key, value);
                console.log(`[orchestrator] Set ${key}=${value} for ${gameId} (world.mt)`);
            }
            fs.writeFileSync(worldMtPath, worldMt);
        }

        if (overrideUpdates.length > 0) {
            const overridesPath = path.join(worldPath, 'world_overrides.conf');
            let overridesContent = fs.existsSync(overridesPath) ? fs.readFileSync(overridesPath, 'utf8') : '';
            for (const { key, value } of overrideUpdates) {
                overridesContent = writeConfKey(overridesContent, key, value);
                console.log(`[orchestrator] Set ${key}=${value} for ${gameId} (overrides)`);
            }
            fs.writeFileSync(overridesPath, overridesContent);
        }

        if (servers.has(gameId)) {
            try {
                await stopServer(gameId);
                const port = findFreePort();
                const vip = findFreeVip();
                const logPath = path.join(LOGS_DIR, `${gameId}.log`);
                try { fs.writeFileSync(logPath, ''); } catch {}
                await preloadAllSkins();
                await syncWorldMods(gameId, worldPath);
                const configGameid = (fs.existsSync(path.join(worldPath, 'world.mt')) ? fs.readFileSync(path.join(worldPath, 'world.mt'), 'utf8') : '').match(/^gameid\s*=\s*(.+)$/m)?.[1]?.trim() ?? 'minetest_game';
                const proc = startServer(gameId, worldPath, port, configGameid);
                servers.set(gameId, { port, vip, process: proc });
                registerRoute(vip, port);
                saveState();
                await waitForServerReady(logPath, 30000);
                console.log(`[orchestrator] Restarted ${gameId} after config change`);
            } catch (err) {
                console.error(`[orchestrator] Restart after config change failed for ${gameId}:`, err);
            }
        }

        return jsonResponse(res, 200, { ok: true });

    } else if (req.method === 'POST' && url.pathname === '/install-game') {
        const body = await readBody(req);
        const { cdbPackage, customDownloadUrl } = body;
        if (!cdbPackage || typeof cdbPackage !== 'string' || !cdbPackage.includes('/')) {
            return jsonResponse(res, 400, { error: 'Invalid or missing cdbPackage' });
        }
        try {
            const gameFolderName = await installGame(cdbPackage, customDownloadUrl);
            return jsonResponse(res, 200, { ok: true, gameFolderName });
        } catch (err) {
            console.error(`[orchestrator] Failed to install game ${cdbPackage}:`, err);
            return jsonResponse(res, 500, { error: err.message });
        }

    } else {
        return jsonResponse(res, 404, { error: 'Not found' });
    }
});

loadState();
preloadAllSkins();
server.listen(PORT, HOST, () => {
    console.log(`[orchestrator] Listening on ${HOST}:${PORT}`);
});
