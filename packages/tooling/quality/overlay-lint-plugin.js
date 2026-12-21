const RADIUS_CLASS = /(?:^|[\s"'`])(?:[\w\-[\]/:.]+:)?rounded(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|es|ee))?(?:-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|\[[^\]]+\]|\([^)]+\)))?(?=$|[\s"'`])/;

export default {
  rules: {
    "no-card-radius": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          radius: "Overlay cards are square: remove the corner radius. Only rounded-full (dots, circles) is allowed.",
        },
      },
      create(context) {
        function check(node, text) {
          if (typeof text === "string" && RADIUS_CLASS.test(text)) context.report({ node, messageId: "radius" });
        }
        return {
          Literal(node) {
            check(node, node.value);
          },
          TemplateElement(node) {
            check(node, node.value.cooked ?? node.value.raw);
          },
          Property(node) {
            const key = node.key.type === "Identifier" ? node.key.name : node.key.value;
            if (key === "borderRadius" || /^border(?:Top|Bottom|Start|End)(?:Left|Right|Start|End)Radius$/.test(key)) {
              context.report({ node, messageId: "radius" });
            }
          },
        };
      },
    },
  },
};
