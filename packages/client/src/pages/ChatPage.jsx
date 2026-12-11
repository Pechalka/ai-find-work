import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import SidePanel from '../components/SidePanel';
import ToolPlate from '../components/ToolPlate';

const API_URL = '/api';

const fmtCost = (c) => `$${(c ?? 0).toFixed(6)}`;


const describeError = (status, body = {}) => {
  if (body.error === 'rate limit') {
    return `Слишком много запросов: не больше ${body.limit} в минуту. Попробуй через ${body.retryAfter} с.`;
  }
  if (body.error === 'daily budget exhausted') {
    return `Дневной бюджет исчерпан: потрачено $${(body.spent ?? 0).toFixed(6)} из $${body.limit}.`;
  }
  return `HTTP ${status}: ${body.error ?? 'неизвестная ошибка'}`;
};

// usage приходит в Anthropic-формате (DeepSeek через Anthropic-фасад):
//   input_tokens               — входные токены, посчитанные заново (не из кэша)
//   cache_read_input_tokens    — входные токены, прочитанные из кэша (hit)
//   cache_creation_input_tokens — токены, записанные в кэш
//   output_tokens              — токены ответа (reasoning отдельно НЕ отдаётся)
const getMeta = (u) => {
  const hit = u.cache_read_input_tokens ?? 0;
  const miss = u.input_tokens ?? 0;
  const created = u.cache_creation_input_tokens ?? 0;
  const input = hit + miss + created;
  const out = u.output_tokens ?? 0;
  return { hit, miss, input, out };
};

const ChatPage = () => {
  const [messages, setMessage] = useState([]);
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');

  const abortRef = useRef(null); 
  const textInput = useRef();

  const loadChat = async () => {
    const res = await fetch(`${API_URL}/chat`);
    const data = await res.json();
    setMessage(data.messages);
  };

  const addToChat = async (text) => {
    setAnswer('');
    setError('');
    let userId = null;
    let ok = false;

    try {
      abortRef.current = new AbortController(); 
      const res = await fetch(`${API_URL}/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: abortRef.current.signal, 
      });
      // if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(describeError(res.status, body));
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n'); // границы SSE-кадров
        buffer = frames.pop(); // последний мог быть неполным — держим
        for (const frame of frames) {
          const json = frame.startsWith('data: ') ? frame.slice(6) : frame;
          const evt = JSON.parse(json); // парсим ТОЛЬКО полные кадры
          if (evt.type === 'start') {
            userId = evt.id;
            setMessage((prev) => [
              ...prev,
              { id: evt.id, role: 'user', content: text },
            ]);
          } else if (evt.type === 'token') {
            full += evt.text;
            setAnswer((a) => a + evt.text);
          } else if (evt.type === 'done') {
            ok = true;
            setAnswer('');
            setMessage((prev) => [
              ...prev,
              { id: evt.id, role: 'assistant', content: evt.content ?? full, usage: evt.usage, cost: evt.cost, tier: evt.tier },
            ]);
          } else if (evt.type === 'error') {
            throw new Error('llm failed');
          } else if (evt.type === 'tool_call') {
              setMessage((prev) => [
                ...prev,
                { id: evt.id, role: 'tool', name: evt.name, input: evt.input, preview: evt.preview , isError: evt.isError  },
              ]);
            }
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') return; 
      console.error('stream failed:', e);
      setError(e.message);
      setAnswer('');
      // откатываем оптимистично добавленное user-сообщение
      if (userId !== null) {
        setMessage((prev) => prev.filter((m) => m.id !== userId));
      }
      return false;
    }

    return ok;
  };

  useEffect(() => {
    loadChat();
  }, []);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const sendData = async () => {
    const text = textInput.current.value.trim();
    if (!text || loading) return;
    textInput.current.value = ''; // очищаем СРАЗУ, а не после генерации
    setLoading(true);

    try {
      const ok = await addToChat(text);
      if (ok === false) textInput.current.value = text; // стрим упал → вернуть текст
    } finally {
      setLoading(false);
    }
  };

  const totals = messages.reduce((acc, m) => {
    if (!m.usage) return acc;
    const meta = getMeta(m.usage);
    acc.input += meta.input;
    acc.output += meta.out;
    acc.cost += m.cost ?? 0;
    return acc;
  }, { input: 0, output: 0, cost: 0 });

  return (
    <div className='columns mt-4'>
      <div className='column'>
        <SidePanel />
      </div>
      <div className='column is-two-thirds'>
        <div className='mt-4'>
          {messages.some((m) => m.usage) && (
            <div className='is-size-7 has-text-grey mb-3'>
              Чат: ↑ {totals.input} in · ↓ {totals.output} out · всего {fmtCost(totals.cost)}
            </div>
          )}
          {messages.map((m) => {
            if (m.role === 'tool') return <ToolPlate key={m.id} m={m} />;

            const meta = m.usage ? getMeta(m.usage) : null;
            return (
              <div key={m.id} className='block'>
                <b>{m.role === 'user' ? 'Вы' : 'AI'}:</b>
                {m.role === 'user' ? (
                  <span style={{ whiteSpace: 'pre-wrap' }}> {m.content}</span>
                ) : (
                  <div className='content'>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                  </div>
                )}
                {meta && (
                  <div className='is-size-7 has-text-grey'>
                    ↑ {meta.input} in (кэш {meta.hit}/{meta.miss}) · ↓ {meta.out} out · {fmtCost(m.cost)}
                    {m.tier === 'peak' && <span className='tag is-warning is-light ml-1'>peak</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {answer && (
          <div key='answer' className='block'>
            <b>answer:</b>
            <div className='content'>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{answer}</ReactMarkdown>
            </div>
          </div>
        )}
        <div className='mt-4'>
          {error && (
            <div style={{ minHeight: '3rem' }} className='notification is-danger is-light is-size-7 py-3 pr-6 mb-2'>
              {error}
              <button className='delete' onClick={() => setError('')} />
            </div>
          )}
          <textarea
            ref={textInput}
            className='textarea'
            placeholder='text  (Enter — отправить, Shift+Enter — перенос)'
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendData();
              }
            }}
          ></textarea>
          <button
            disabled={loading || answer}
            className='button is-primary mt-1'
            onClick={sendData}
          >
            {loading ? 'думает…' : 'send'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ChatPage;
