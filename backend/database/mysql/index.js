// A MySQL database driver for Mongoose. The models, validation, hooks, populate and the
// company/branch filters stay Mongoose's; only the storage below them is MySQL. See README.md.
const mongoose = require('mongoose');
const NativeConnection = require('mongoose/lib/drivers/node-mongodb-native/connection');
const Collection = require('mongoose/lib/drivers/node-mongodb-native/collection');
const STATES = require('mongoose/lib/connectionState');
const { MysqlClient } = require('./client');

class Connection extends NativeConnection {
    async createClient(uri, options = {}) {
        if (this._destroyCalled) throw new Error('Connection has been closed and destroyed');
        this.readyState = STATES.connecting;
        this._connectionString = uri;
        for (const name of ['autoIndex', 'autoCreate', 'bufferCommands', 'bufferTimeoutMS', 'sanitizeFilter']) if (options[name] != null) this.config[name] = options[name];
        const schemaOf = (collection) => {
            const model = Object.values(this.models).find((m) => m.collection.name === collection)
                || Object.values(this.base.models).find((m) => m.collection.name === collection);
            return model ? model.schema : null;
        };
        const client = new MysqlClient(uri, options, schemaOf);
        try {
            await client.connect();
        } catch (error) {
            this.readyState = STATES.disconnected;
            await client.close().catch(() => {});
            throw error;
        }
        this.client = client;
        this.db = client.db();
        this.name = client.databaseName;
        this.host = client.host;
        this.port = client.port;
        this._closeCalled = false;
        this.onOpen();
        for (const collection of Object.values(this.collections)) collection.onOpen();
        return this;
    }
}

const isMysqlUri = (uri) => /^mysql:\/\//i.test(String(uri || ''));
/** Makes Mongoose use MySQL. Call before connecting. */
const install = () => mongoose.setDriver({ Connection, Collection });

module.exports = { install, isMysqlUri, driver: { Connection, Collection } };
