#!/usr/bin/env node
// mcp-dash.mjs — stdio-сервер MCP для агентов диспетчерской (протокол и инструменты — dashboard/dash-mcp.mjs).
// Запуск: node scripts/dev/mcp-dash.mjs; агент получает порт и папку данных из окружения своего процесса.
import { serve } from "./dashboard/dash-mcp.mjs";

serve();
