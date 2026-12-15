/**
 * @file orchestrator/src/server/http/routes/adminSettingsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the deployment settings and Google OAuth route definitions
 * @description
 * The admin settings pairs (timezone, recipe, notifications, chat memory, calendar, Notion,
 * Google Calendar) and the two Google OAuth flows, each gated with isAdminAuthorized except the
 * two callbacks — those are deliberately open and rely on the single-use state nonce instead,
 * because Google's redirect is a plain browser GET with no way to attach a header of its own.
 * That asymmetry is the one thing to keep in mind when editing this file: the callback routes
 * must not be moved inside a shared gate.
 *
 * @api-declaration
 * adminSettingsRoutes() — the settings pairs and the Google OAuth flows
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import {
  handleCalendarSettingsGet,
  handleCalendarSettingsSet,
  handleGoogleCalendarSettingsGet,
  handleGoogleCalendarSettingsSet,
} from '../../admin/bootSettingsRoutes.js';
import {
  handleChatMemorySettingsGet,
  handleChatMemorySettingsSet,
  handleNotificationSettingsGet,
  handleNotificationSettingsSet,
  handleRecipeSettingsGet,
  handleRecipeSettingsSet,
  handleTimezoneGet,
  handleTimezoneSet,
} from '../../admin/workspaceSettingsRoutes.js';
import { withAdmin } from './adminGate.js';
import { route, type Route } from './route.js';

export function adminSettingsRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/timezone',
      withAdmin(async (_req, res, deps) => {
        await handleTimezoneGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/timezone',
      withAdmin(async (req, res, deps) => {
        await handleTimezoneSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/recipe-settings',
      withAdmin(async (_req, res, deps) => {
        await handleRecipeSettingsGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/recipe-settings',
      withAdmin(async (req, res, deps) => {
        await handleRecipeSettingsSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/notification-settings',
      withAdmin(async (_req, res, deps) => {
        await handleNotificationSettingsGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/notification-settings',
      withAdmin(async (req, res, deps) => {
        await handleNotificationSettingsSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/chat-memory-settings',
      withAdmin(async (_req, res, deps) => {
        await handleChatMemorySettingsGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/chat-memory-settings',
      withAdmin(async (req, res, deps) => {
        await handleChatMemorySettingsSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/calendar-settings',
      withAdmin(async (_req, res, deps) => {
        await handleCalendarSettingsGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/calendar-settings',
      withAdmin(async (req, res, deps) => {
        await handleCalendarSettingsSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/google-calendar-settings',
      withAdmin(async (_req, res, deps) => {
        await handleGoogleCalendarSettingsGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/google-calendar-settings',
      withAdmin(async (req, res, deps) => {
        await handleGoogleCalendarSettingsSet(req, res, deps);
      }),
    ),
  ];
}
