const { WebSocketServer, WebSocket } = require('ws');
const jwt = require('jsonwebtoken');

let wss = null;

const idString = (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'object' && value._id) return String(value._id);
    return String(value);
};

/**
 * Whose browser a connection is, from the access token the client puts in the URL (?token=):
 * { companyId, allCompanies } or null (no valid token: it receives nothing). Only the signature is
 * checked, not the 20-minute expiry: a page stays open for days, and a connection only learns
 * "this kind of record of your company changed", never the record itself.
 */
const connectionAudience = (req) => {
    try {
        const token = new URL(req.url || '', 'http://localhost').searchParams.get('token');
        if (!token) return null;
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'secret123', { ignoreExpiration: true });
        const role = String(decoded.role || '').toLowerCase();
        return { companyId: idString(decoded.companyId), allCompanies: role === 'super_admin' || role === 'superadmin' };
    } catch {
        return null;
    }
};

// What a message carries: which kind of record changed (entity, action) and these ids, which the
// screens use (a permission change names the company and the user or role). Before, the whole
// record (customer names, phone numbers...) went to every connected browser of every company.
const MESSAGE_FIELDS = ['_id', 'id', 'companyId', 'branchId', 'userId', 'role'];
const messageData = (data) => {
    if (!data || typeof data !== 'object') return {};
    return Object.fromEntries(MESSAGE_FIELDS
        .filter((field) => data[field] !== undefined && data[field] !== null)
        .map((field) => [field, typeof data[field] === 'object' ? idString(data[field]) : data[field]]));
};

const initSocket = (server) => {
    wss = new WebSocketServer({ server, path: '/ws' });

    wss.on('connection', (ws, req) => {
        console.log(`[WebSocket Server] Client connected from ${req.socket.remoteAddress}`);
        ws.audience = connectionAudience(req);
        ws.isAlive = true;

        ws.on('pong', () => {
            ws.isAlive = true;
        });

        ws.on('message', (message) => {
            console.log('[WebSocket Server] Received message:', message.toString());
        });

        ws.on('close', () => {
            console.log('[WebSocket Server] Client disconnected');
        });

        ws.on('error', (err) => {
            console.error('[WebSocket Server] Client error:', err);
        });
    });

    // 30-second ping interval to keep production reverse proxies (Nginx/Cloudflare/Coolify) from dropping idle connections
    const pingInterval = setInterval(() => {
        if (!wss) return;
        wss.clients.forEach((ws) => {
            if (ws.isAlive === false) {
                return ws.terminate();
            }
            ws.isAlive = false;
            try {
                ws.ping();
            } catch (_) {}
        });
    }, 30000);

    wss.on('close', () => {
        clearInterval(pingInterval);
    });

    console.log('[WebSocket Server] WebSocket Server attached to HTTP server successfully with keepalive enabled.');
    return wss;
};

const getWss = () => {
    return wss;
};

const broadcastCrmUpdate = (entity, action, data) => {
    if (!wss) {
        console.warn('[WebSocket Server] Cannot broadcast update; WebSocket server not initialized.');
        return;
    }
    try {
        const summary = messageData(data);
        const payload = JSON.stringify({
            type: 'crm_update',
            entity,
            action,
            data: summary,
            timestamp: new Date().toISOString()
        });

        console.log(`[WebSocket Broadcast] ${entity}:${action}`);

        // Only the browsers of the record's company (every signed-in one when the record names
        // none, e.g. a delete), so a change no longer makes every open screen of every company reload.
        const companyId = summary.companyId || null;
        wss.clients.forEach((client) => {
            if (client.readyState !== WebSocket.OPEN || !client.audience) return;
            if (companyId && !client.audience.allCompanies && client.audience.companyId !== companyId) return;
            client.send(payload);
        });
    } catch (err) {
        console.error('[WebSocket Broadcast Error]', err);
    }
};

module.exports = {
    initSocket,
    getWss,
    broadcastCrmUpdate
};
