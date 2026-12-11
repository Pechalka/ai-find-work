const SettingsPage = () => {
  return (
    <div className='mt-4'>
      <h1 className='title'>Настройки</h1>
      <div className='content'>
        <p>
          Настроек в браузере нет и не будет: всё, что влияет на модель и деньги, живёт
          в <code>packages/backend/.env</code>. Ключи LLM в клиент не попадают — иначе
          они утекли бы в bundle вместе с фронтендом.
        </p>
        <p>Что настраивается на стороне backend:</p>
        <ul>
          <li>
            <code>LLM_PROVIDER</code> — <code>deepseek</code> (облако) или{' '}
            <code>ollama</code> (локальная модель);
          </li>
          <li>
            <code>AGENT_MODEL</code> — конкретная модель поверх провайдера;
          </li>
          <li>
            <code>AGENT_IMPL</code> — реализация агента: <code>loop</code>,{' '}
            <code>graph</code>, <code>graph-lc</code>;
          </li>
          <li>
            <code>RATE_LIMIT_PER_MIN</code> и <code>DAILY_BUDGET_USD</code> — лимиты из
            главы про деньги.
          </li>
        </ul>
        <p className='has-text-grey is-size-7'>
          Шаблон всех переменных — <code>packages/backend/.env.example</code>.
        </p>
      </div>
    </div>
  );
};

export default SettingsPage;
