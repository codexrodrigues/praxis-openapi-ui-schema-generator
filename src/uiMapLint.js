export function lintUiMapForSchema(schemaName, schema, uiMap) {
  const warnings = [];
  const errors = [];
  const props = schema?.properties || {};
  const mapForSchema = uiMap?.[schemaName] || {};

  for (const [propName, override] of Object.entries(mapForSchema)) {
    const exists = !!props[propName];
    if (!exists) warnings.push(`Propriedade '${propName}' não existe no schema '${schemaName}'.`);
    const xui = override?.['x-ui'];
    if (xui && typeof xui === 'object') {
      const ct = xui.controlType;
      const hasEndpoint = typeof xui.endpoint === 'string' && xui.endpoint.length > 0;
      const hasOptions = Array.isArray(xui.options) && xui.options.length > 0;
      if (ct === 'select' && hasEndpoint) {
        if (!xui.valueField || !xui.displayField) errors.push(`'${schemaName}.${propName}': select remoto requer valueField/displayField.`);
        if (hasOptions) warnings.push(`'${schemaName}.${propName}': select remoto com options locais (confere se é intencional).`);
      }
      if (ct === 'select' && !hasEndpoint) {
        // Se não há endpoint e a propriedade também não possui enum, é potencialmente insuficiente
        const baseProp = props[propName] || {};
        const hasEnum = Array.isArray(baseProp.enum) && baseProp.enum.length > 0;
        if (!hasEnum) warnings.push(`'${schemaName}.${propName}': select sem endpoint e sem enum — defina endpoint ou options.`);
      }
      if (ct === 'checkbox' && hasOptions) {
        if (xui.options.length !== 2) warnings.push(`'${schemaName}.${propName}': checkbox com options != 2 (esperado binário).`);
      }
    }
  }
  return { warnings, errors };
}
