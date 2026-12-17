// Owns the built-in preset's extra prompt clauses, shared by seeding and exact migration.
const builtinPromptConstraints = `【内置规则集附加约束】
* 引号（“”‘’「」『』）内的角色台词是人物原话：除规则明确针对台词内容（如模板台词、俗套称呼、身体比嘴诚实）外，不得按旁白清理规则删改台词；台词中的词只作为人物用词保留，不因旁白规则替换。
* 不把「这意味着」「首先/其次/总之」「精确数字」「名词化」「设问」「明喻」等通用书面特征当作必须删除的 AI 味；只有对应规则明确命中时才处理。`;

export function withBuiltinPresetConstraints(prompt) {
    const marker = '\n\n【输出格式】';
    if (prompt.includes(marker)) {
        return prompt.replace(marker, `\n\n${builtinPromptConstraints}${marker}`);
    }
    return `${prompt}\n\n${builtinPromptConstraints}`;
}
