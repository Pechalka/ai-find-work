const ToolPlate = ({ m }) => {
  const hasArgs = m.input && Object.keys(m.input).length > 0;
  const color = m.isError ? 'is-danger' : 'is-link';
  const icon = m.isError ? '⚠️' : '🔧';
  const preview = m.preview ?? '';
  const truncated = preview.length >= 100;
  return (
    <div className={`notification ${color} is-light is-size-7 py-2 my-2`}>
      <span className={`tag ${color} is-light mr-2`}>
        {icon} {m.name}
      </span>
      <span className="has-text-grey">
        {hasArgs ? JSON.stringify(m.input) : 'без аргументов'}
      </span>
      <div className="is-family-monospace mt-1 has-text-grey-dark">
        {preview}{truncated ? '…' : ''}
      </div>
    </div>
  );
};

export default ToolPlate;
