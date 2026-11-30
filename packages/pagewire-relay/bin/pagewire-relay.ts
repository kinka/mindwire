#!/usr/bin/env bun
// pagewire-relay [--port 8010] [--host 127.0.0.1] [--cors-origin https://a.example.com ...]
import { parseArgs } from 'node:util';
import { startRelay } from '../src/server.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: process.env.PORT ?? '8010' },
    host: { type: 'string', default: process.env.HOST ?? '127.0.0.1' },
    'cors-origin': { type: 'string', multiple: true, default: [] },
  },
});
const cors = values['cors-origin']!.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
startRelay({ port: Number(values.port), host: values.host, ...(cors.length ? { corsOrigins: cors } : {}) });
