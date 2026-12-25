module.exports = {
	printWidth: 120, // Specify the line length that the printer will wrap on.
	tabWidth: 2, // Specify the number of spaces per indentation-level.
	useTabs: true, // Indent lines with tabs instead of spaces.
	semi: true, // Print semicolons at the ends of statements.
	singleQuote: false, // Use single quotes instead of double quotes.
	quoteProps: "as-needed", // Change when properties in objects are quoted.
	jsxSingleQuote: false, // Use single quotes instead of double quotes in JSX.
	trailingComma: "all", // Print trailing commas wherever possible in multi-line comma-separated syntactic structures.
	bracketSpacing: true, // Print spaces between brackets in object literals.
	bracketSameLine: true, // Put the > of a multi-line HTML (HTML, JSX, Vue, Angular) element at the end of the last line instead of being alone on the next line (does not apply to self closing elements).
	arrowParens: "always", // Include parentheses around a sole arrow function parameter.
	overrides: [
		{
			// 毎回読み込む文書の量を増やさないため、表の列幅をそろえる空白を入れない（1 段落 1 行で書く）
			files: [
				"CLAUDE.md",
				".claude/rules/*.md",
				".claude/agents/*.md",
				".claude/skills/*/SKILL.md",
				".claude/skills/lead/*.md",
			],
			options: { proseWrap: "never" },
		},
	],
};
