import React from 'react';

// Цвет числа по значению score (1..100).
const scoreColor = (s) =>
  s >= 70 ? 'has-text-success' : s >= 40 ? 'has-text-warning' : 'has-text-danger';

const AnalysisPanel = ({ loading, error, data }) => {
  const match = data?.match;
  const score = match?.score;

  return (
    <div className='notification is-light mt-3 mb-0 '>
      {loading && <p className='has-text-grey'>Считаем совпадение…</p>}

      {!loading && error && <p className='has-text-danger'>{error}</p>}

      {!loading && !error && match && (
        <>
          <div className='is-flex is-align-items-baseline mb-2'>
            <span className={`title is-3 mb-0 ${scoreColor(score)}`}>
              {score}
            </span>
            <span className='ml-2 has-text-grey'>/ 100 совпадение</span>
          </div>

          {data.skills?.length > 0 && (
            <div className='mb-2'>
              <p className='has-text-weight-semibold'>🧰 Навыки</p>
              <div className='tags'>
                {data.skills.map((skill, i) => (
                  <span key={i} className='tag is-link is-light'>
                    {skill}
                  </span>
                ))}
              </div>
            </div>
          )}

          {match.strengths?.length > 0 && (
            <div className='mb-2'>
              <p className='has-text-weight-semibold'>✅ Сильные стороны</p>
              <ul>
                {match.strengths.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}

          {match.gap?.length > 0 && (
            <div className='mb-2'>
              <p className='has-text-weight-semibold'>⚠️ Чего не хватает</p>
              <ul>
                {match.gap.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          )}

          {match.questions?.length > 0 && (
            <div className='mb-2'>
              <p className='has-text-weight-semibold'>❓ Вопросы работодателю</p>
              <ul>
                {match.questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default AnalysisPanel;
