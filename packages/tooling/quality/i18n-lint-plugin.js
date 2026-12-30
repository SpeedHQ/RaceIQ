const WORD = /\p{L}{3,}/u;
const ADDRESS_OR_FILE = /https?:\/\/\S+|(?:[\w-]+\/)+|\b[\w-]+(?:\.[\w-]+)+\b/g;
const TEXT_ATTRIBUTES = new Set(["alt", "aria-description", "aria-label", "aria-roledescription", "aria-valuetext", "placeholder", "title"]);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const noHardcodedText = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { allow: { type: "array", items: { type: "string" } } }, additionalProperties: false }],
    messages: { hardcoded: "\"{{text}}\" cannot be translated. Add a message to packages/client-platform/messages and use m.<key>()." },
  },
  create(context) {
    const allowed = context.options[0]?.allow ?? [];
    const allowedWords = allowed.length > 0 ? new RegExp(`(?<!\\p{L})(?:${allowed.map(escapeRegExp).join("|")})(?!\\p{L})`, "gu") : null;
    const check = (node, text) => {
      const words = text.replace(/&#?\w+;/g, " ").trim();
      const translatable = words.replace(ADDRESS_OR_FILE, " ");
      if (WORD.test(allowedWords ? translatable.replace(allowedWords, " ") : translatable)) context.report({ node, messageId: "hardcoded", data: { text: words.slice(0, 60) } });
    };
    const checkValue = (node) => {
      if (!node) return;
      if (node.type === "Literal" && typeof node.value === "string") check(node, node.value);
      else if (node.type === "TemplateLiteral") for (const quasi of node.quasis) check(node, quasi.value.cooked ?? "");
      else if (node.type === "ConditionalExpression") {
        checkValue(node.consequent);
        checkValue(node.alternate);
      } else if (node.type === "LogicalExpression") checkValue(node.right);
    };
    return {
      JSXText: (node) => check(node, node.value),
      JSXExpressionContainer(node) {
        if (node.parent.type === "JSXElement" || node.parent.type === "JSXFragment") checkValue(node.expression);
      },
      JSXAttribute(node) {
        if (!TEXT_ATTRIBUTES.has(node.name.name)) return;
        checkValue(node.value?.type === "JSXExpressionContainer" ? node.value.expression : node.value);
      },
    };
  },
};

export default { meta: { name: "raceiq-i18n" }, rules: { "no-hardcoded-text": noHardcodedText } };
