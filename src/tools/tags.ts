import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import type { ActualClient } from '../actual/client.js';
import { resolveTag } from '../actual/client.js';
import {
  addTagsToNotes,
  normalizeTagList,
  normalizeTagName,
  parseTags,
  removeTagsFromNotes,
  renameTagInNotes,
} from '../actual/tags.js';
import { jsonResult, runTool } from './shared.js';

export function registerTagTools(server: McpServer, client: ActualClient): void {
  server.registerTool(
    'create_tag',
    {
      title: 'Create managed tag',
      description:
        'Create a managed tag (without #) with optional color and description. Tags are attached to transactions as #tag in notes via apply_tags.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        tag: z.string().min(1).describe('Tag name, without # and without whitespace'),
        color: z.string().optional().describe('Optional hex color, e.g. #ff8800'),
        description: z.string().optional(),
      },
    },
    async ({ tag, color, description }) =>
      runTool(async () => {
        const name = normalizeTagName(tag);
        const result = await client.runWrite(async () => {
          const existing = await api.getTags();
          const duplicate = existing.find(t => t.tag === name);
          if (duplicate) {
            throw new Error(`Tag "${name}" already exists (id: ${duplicate.id})`);
          }
          const id = await api.createTag({
            tag: name,
            color: color ?? null,
            description: description ?? null,
          });
          return { id, tag: name };
        });
        return jsonResult({ created: result });
      }),
  );

  server.registerTool(
    'update_tag',
    {
      title: 'Update or rename managed tag',
      description:
        'Update a managed tag color/description or rename it. When renaming, transaction notes using #old are rewritten to #new by default.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        tag: z.string().min(1).describe('Current tag name (with or without #) or tag id'),
        new_tag: z.string().optional().describe('New tag name if renaming'),
        color: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        rewrite_transaction_notes: z
          .boolean()
          .optional()
          .describe('Rewrite #old to #new in transaction notes on rename (default true)'),
      },
    },
    async ({ tag, new_tag, color, description, rewrite_transaction_notes }) =>
      runTool(async () => {
        const result = await client.runWrite(async () => {
          const tags = await api.getTags();
          const target = resolveTag(tag, tags);
          const newName = new_tag ? normalizeTagName(new_tag) : undefined;
          if (newName && newName !== target.tag) {
            const duplicate = tags.find(t => t.tag === newName && t.id !== target.id);
            if (duplicate) throw new Error(`Tag "${newName}" already exists (id: ${duplicate.id})`);
          }

          const fields: { tag?: string; color?: string | null; description?: string | null } = {};
          if (newName !== undefined) fields.tag = newName;
          if (color !== undefined) fields.color = color;
          if (description !== undefined) fields.description = description;
          if (Object.keys(fields).length === 0) {
            throw new Error('Nothing to update: provide new_tag, color or description');
          }

          await api.updateTag(target.id, fields);

          let rewritten = 0;
          if (
            newName &&
            newName !== target.tag &&
            rewrite_transaction_notes !== false
          ) {
            for (const account of await api.getAccounts()) {
              const transactions = await api.getTransactions(
                account.id,
                '1900-01-01',
                '9999-12-31',
              );
              const stack = [...transactions];
              while (stack.length > 0) {
                const transaction = stack.pop()!;
                if (transaction.subtransactions) stack.push(...transaction.subtransactions);
                const notes = transaction.notes ?? '';
                const next = renameTagInNotes(notes, target.tag, newName);
                if (next !== notes) {
                  await api.updateTransaction(transaction.id, { notes: next });
                  rewritten++;
                }
              }
            }
          }

          return {
            id: target.id,
            old_tag: target.tag,
            new_tag: newName ?? target.tag,
            rewritten_transactions: rewritten,
          };
        });
        return jsonResult({ updated: result });
      }),
  );

  server.registerTool(
    'delete_tag',
    {
      title: 'Delete managed tag',
      description:
        'Delete a managed tag from the tag catalog. This does NOT remove #tag from transaction notes. Requires confirm=true after preview.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        tag: z.string().min(1).describe('Tag name or id'),
        confirm: z.boolean().optional().describe('Must be true to actually delete'),
      },
    },
    async ({ tag, confirm }) =>
      runTool(async () => {
        if (!confirm) {
          const tags = await client.runRead(async () => api.getTags());
          const target = resolveTag(tag, tags);
          return jsonResult({
            preview: true,
            message:
              'Deleting a managed tag removes its color/description only; #hashtags in transaction notes remain. Call again with confirm=true to delete.',
            tag: target,
          });
        }
        const deleted = await client.runWrite(async () => {
          const tags = await api.getTags();
          const target = resolveTag(tag, tags);
          await api.deleteTag(target.id);
          return target;
        });
        return jsonResult({ deleted: { id: deleted.id, tag: deleted.tag } });
      }),
  );

  server.registerTool(
    'apply_tags',
    {
      title: 'Apply or remove tags on transactions',
      description:
        'Add and/or remove #tags in the notes of selected transactions. Existing notes and other tags are preserved. Optionally creates missing managed tags in the catalog.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        transaction_ids: z.array(z.string().min(1)).min(1).max(200).describe('Transaction IDs'),
        add: z.array(z.string()).optional().describe('Tags to add (with or without #)'),
        remove: z.array(z.string()).optional().describe('Tags to remove (with or without #)'),
        create_missing: z
          .boolean()
          .optional()
          .describe('Create missing managed tags in the catalog (default true)'),
      },
    },
    async ({ transaction_ids, add, remove, create_missing }) =>
      runTool(async () => {
        const tagsToAdd = normalizeTagList(add ?? []);
        const tagsToRemove = normalizeTagList(remove ?? []);
        if (tagsToAdd.length === 0 && tagsToRemove.length === 0) {
          throw new Error('Provide at least one tag in add or remove');
        }

        const result = await client.runWrite(async () => {
          const uniqueIds = [...new Set(transaction_ids)];
          const accounts = await api.getAccounts();
          const index = new Map<string, { accountId: string; notes: string }>();
          for (const account of accounts) {
            const transactions = await api.getTransactions(
              account.id,
              '1900-01-01',
              '9999-12-31',
            );
            const stack = [...transactions];
            while (stack.length > 0) {
              const transaction = stack.pop()!;
              index.set(transaction.id, {
                accountId: account.id,
                notes: transaction.notes ?? '',
              });
              if (transaction.subtransactions) {
                stack.push(...transaction.subtransactions);
              }
            }
          }

          const missing = uniqueIds.filter(id => !index.has(id));
          if (missing.length > 0) {
            throw new Error(`Unknown transaction id(s): ${missing.join(', ')}`);
          }

          if (create_missing !== false && tagsToAdd.length > 0) {
            const existingTags = await api.getTags();
            const existingNames = new Set(existingTags.map(tag => tag.tag));
            for (const name of tagsToAdd) {
              if (!existingNames.has(name)) {
                await api.createTag({ tag: name, color: null, description: null });
                existingNames.add(name);
              }
            }
          }

          const changes: Array<Record<string, unknown>> = [];
          for (const id of uniqueIds) {
            const original = index.get(id)!.notes;
            let next = original;
            if (tagsToRemove.length > 0) next = removeTagsFromNotes(next, tagsToRemove);
            if (tagsToAdd.length > 0) next = addTagsToNotes(next, tagsToAdd);
            if (next !== original) {
              await api.updateTransaction(id, { notes: next });
            }
            changes.push({
              id,
              changed: next !== original,
              notes_before: original,
              notes_after: next,
              tags_before: parseTags(original),
              tags_after: parseTags(next),
            });
          }
          return { updated: changes.filter(c => c.changed).length, transactions: changes };
        });

        return jsonResult(result);
      }),
  );
}
