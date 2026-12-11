import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import AnalysisPanel from './AnalysisPanel';

const API_URL = '/api';

// Цвет тега по статусу отклика (как scoreColor в AnalysisPanel).
const STATUS_TAG = {
  applied: 'is-info',
  interview: 'is-warning',
  offer: 'is-success',
  rejected: 'is-danger',
};

const SidePanel = () => {
  const [tab, setTab] = useState('vacancies'); // 'vacancies' | 'resume' | 'applications'
  const [vacancies, setVacancies] = useState([]);
  const [resume, setResume] = useState(null);
  const [applications, setApplications] = useState([]);
  const [appsLoading, setAppsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Состояние плашки «Сравнить» (одна активная вакансия за раз).
  const [activeId, setActiveId] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const reqRef = useRef(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [vRes, rRes, aRes] = await Promise.all([
          fetch(`${API_URL}/vacancies`),
          fetch(`${API_URL}/resume`),
          fetch(`${API_URL}/applications`),
        ]);
        if (!vRes.ok || !rRes.ok || !aRes.ok) {
          throw new Error(`HTTP ${vRes.status}/${rRes.status}/${aRes.status}`);
        }
        const [vData, rData, aData] = await Promise.all([
          vRes.json(),
          rRes.json(),
          aRes.json(),
        ]);
        if (!alive) return;
        setVacancies(vData);
        setResume(rData);
        setApplications(aData);
      } catch (e) {
        if (!alive) return;
        console.error('SidePanel load failed:', e);
        setError('Не удалось загрузить данные');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // «Обсудить в чате» = перейти на страницу чата с готовым вопросом в поле ввода.
  // Отдельного канала клиент→чат нет, поэтому вопрос едет в query (?ask=…),
  // ChatPage подставит его в textarea и сразу вычистит параметр из адреса.
  const navigate = useNavigate();
  const handleDiscuss = (vacancy) => {
    const text =
      `Расскажи подробнее про вакансию #${vacancy.id} (${vacancy.company}) ` +
      'и оцени, насколько она мне подходит.';
    navigate(`/?ask=${encodeURIComponent(text)}`);
  };

  const handleCompare = async (vacancy) => {
    // Повторный клик по той же вакансии — свернуть плашку.
    if (activeId === vacancy.id) {
      reqRef.current++; // отменяем возможный pending
      setActiveId(null);
      setAnalysis(null);
      setAnalysisLoading(false);
      setAnalysisError('');
      return;
    }

    const token = ++reqRef.current;
    setActiveId(vacancy.id);
    setAnalysis(null);
    setAnalysisError('');
    setAnalysisLoading(true);

    try {
      const res = await fetch(`${API_URL}/vacancies/${vacancy.id}/analyze`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (reqRef.current !== token) return; // результат устарел
      setAnalysis(data);
    } catch (e) {
      if (reqRef.current !== token) return;
      console.error('analyze failed:', e);
      setAnalysisError('Не удалось получить анализ');
    } finally {
      if (reqRef.current === token) setAnalysisLoading(false);
    }
  };

  // Точечный рефетч только откликов: не трогает глобальные loading/error.
  const refreshApplications = async () => {
    try {
      setAppsLoading(true);
      const res = await fetch(`${API_URL}/applications`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setApplications(await res.json());
    } catch (e) {
      console.error('refresh applications failed:', e);
    } finally {
      setAppsLoading(false);
    }
  };

  const renderVacancies = () => {
    if (!vacancies.length) return <p className='has-text-grey'>Вакансий нет.</p>;
    return (
      <div style={{ maxHeight: '70vh', overflow: 'auto' }}>
        {vacancies.map((v) => (
          <div key={v.id} className='box mb-3'>
            <p className='has-text-weight-semibold'>{v.title}</p>
            <p className='is-size-7 has-text-grey'>
              {v.company} · {v.city} · {v.format}
            </p>
            <p className='is-size-7 mt-1'>
              💰 {v.salary ?? '—'} · 🎯 {v.experience ?? '—'}
            </p>
            <div className='buttons mt-2'>
              <button
                className='button is-small is-link'
                onClick={() => handleDiscuss(v)}
              >
                Обсудить в чате
              </button>
              <button
                className='button is-small'
                onClick={() => handleCompare(v)}
              >
                Сравнить
              </button>
            </div>
            {activeId === v.id && (
              <AnalysisPanel
                loading={analysisLoading}
                error={analysisError}
                data={analysis}
              />
            )}
          </div>
        ))}
      </div>
    );
  };

  const renderApplications = () => (
    <div>
      <div className='level mb-3'>
        <div className='level-left'>
          <span className='has-text-grey is-size-7'>
            всего: {applications.length}
          </span>
        </div>
        <div className='level-right'>
          <button
            className={`button is-small ${appsLoading ? 'is-loading' : ''}`}
            onClick={refreshApplications}
            disabled={appsLoading}
          >
            Обновить
          </button>
        </div>
      </div>

      {!applications.length ? (
        <p className='has-text-grey'>Пока нет откликов.</p>
      ) : (
        <div style={{ maxHeight: '70vh', overflow: 'auto' }}>
          {applications.map((a) => (
            <div key={a.id} className='box mb-3'>
              <p className='has-text-weight-semibold'>
                {a.company} — {a.position}
              </p>
              <p className='is-size-7 mt-1'>
                <span className={`tag ${STATUS_TAG[a.status] ?? 'is-light'}`}>
                  {a.status}
                </span>
                <span className='has-text-grey ml-2'>
                  создан: {new Date(a.created_at).toLocaleDateString()}
                </span>
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderResume = () => {
    if (!resume?.text) return <p className='has-text-grey'>Резюме не загружено.</p>;
    return (
      <div className='box' style={{ maxHeight: '70vh', overflow: 'auto' }}>
        <div style={{ whiteSpace: 'pre-wrap' }}>{resume.text}</div>
      </div>
    );
  };

  return (
    <div>
      <div className='tabs is-boxed'>
        <ul>
          <li className={tab === 'vacancies' ? 'is-active' : ''}>
            <a onClick={() => setTab('vacancies')}>Вакансии</a>
          </li>
          <li className={tab === 'resume' ? 'is-active' : ''}>
            <a onClick={() => setTab('resume')}>Резюме</a>
          </li>
          <li className={tab === 'applications' ? 'is-active' : ''}>
            <a onClick={() => setTab('applications')}>Отклики</a>
          </li>
        </ul>
      </div>

      {loading && <p className='has-text-grey'>Загрузка…</p>}
      {error && <p className='has-text-danger'>{error}</p>}
      {!loading && !error &&
        (tab === 'resume'
          ? renderResume()
          : tab === 'applications'
            ? renderApplications()
            : renderVacancies())}
    </div>
  );
};

export default SidePanel;
