import assert from 'node:assert/strict';
import test from 'node:test';
import { answerWithModel } from '../src/model-answer.mjs';

test('Opus can cite a long source while receiving every message in the thread', async () => {
  const document = {
    title: 'Sample Reports Guide',
    source: 'https://example.com/articles/reports',
    text: 'Reports require a viewer license.\n' + 'More report examples follow.\n'.repeat(800),
  };
  const thread = [
    { text: 'How do I open a report?' },
    { text: 'Please include any permission I need.' },
    { text: 'Can you answer both questions?' },
  ];
  const ai = {
    async run(model, request) {
      assert.equal(model, 'anthropic/claude-opus-5.5');
      const input = JSON.parse(request.messages[0].content);
      assert.deepEqual(input.thread, thread);
      assert.deepEqual(input.documents, [{ id: 'D1', title: document.title, text: document.text }]);
      return {
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify({ answer: 'You need a viewer license.', source_ids: ['D1'] }) }],
      };
    },
  };

  const answer = await answerWithModel(ai, [document], thread, {
    selectedModel: 'anthropic/claude-opus-5.5',
  });
  assert.deepEqual(answer, { text: 'You need a viewer license.', sources: [document], generated: true });
});
