function modifierMatchesId (modifier, idOrIds) {
  if (!modifier) return false
  if (Array.isArray(idOrIds)) {
    return idOrIds.includes(modifier.uuid) || idOrIds.includes(modifier.id)
  }
  return modifier.uuid === idOrIds || modifier.id === idOrIds
}

exports.getAttributeValue = function (prop) {
  let x = prop.value
  for (const mod of prop.modifiers) {
    if (mod.operation !== 0) continue
    x += mod.amount
  }
  let y = x
  for (const mod of prop.modifiers) {
    if (mod.operation !== 1) continue
    y += x * mod.amount
  }
  for (const mod of prop.modifiers) {
    if (mod.operation !== 2) continue
    y += y * mod.amount
  }
  return y
}

exports.createAttributeValue = function (base) {
  const attributes = {
    value: base,
    modifiers: []
  }
  return attributes
}

exports.cloneAttributes = function (attributes) {
  if (!attributes) return attributes
  const cloned = {}
  for (const key of Object.keys(attributes)) {
    const attr = attributes[key]
    if (attr && typeof attr === 'object') {
      cloned[key] = {
        ...attr,
        modifiers: Array.isArray(attr.modifiers) ? attr.modifiers.map(mod => ({ ...mod })) : []
      }
    } else {
      cloned[key] = attr
    }
  }
  return cloned
}

exports.addAttributeModifier = function (attributes, modifier) {
  return {
    ...attributes,
    modifiers: [...attributes.modifiers, modifier]
  }
}

exports.checkAttributeModifier = function (attributes, uuid) {
  for (const modifier of attributes.modifiers) {
    if (modifierMatchesId(modifier, uuid)) return true
  }
  return false
}

exports.deleteAttributeModifier = function (attributes, uuid) {
  return {
    ...attributes,
    modifiers: attributes.modifiers.filter(modifier => !modifierMatchesId(modifier, uuid))
  }
}
