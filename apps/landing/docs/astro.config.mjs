// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightSidebarTopics from 'starlight-sidebar-topics';
import { ARCHIVE_PAGES, ARCHIVE_GROUPS } from './src/archive.mjs';
// https://astro.build/config
export default defineConfig({
	base: '/docs',
	integrations: [
		starlight({
			title: 'Karajan Code',
			head: [
				{
					tag: 'link',
					attrs: { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
				},
				{
					tag: 'link',
					attrs: { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: true },
				},
				{
					tag: 'link',
					attrs: { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap' },
				},
				{
					tag: 'script',
					content: `var o=new MutationObserver(function(){var t=document.documentElement.dataset.theme;if(t){try{localStorage.setItem('theme',t);localStorage.setItem('starlight-theme',t);}catch(e){}}});o.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});document.addEventListener('change',function(e){var t=e.target;if(t&&t.closest&&t.closest('starlight-theme-select')){e.stopImmediatePropagation();var v=t.value;document.documentElement.dataset.theme=(v==='auto')?'':v;}},true);window.__kjThemeInit=1;document.addEventListener('DOMContentLoaded',function(){var a=document.querySelector('.site-title');if(a)a.href='/';});`,
				},
				{
					tag: 'script',
					attrs: { async: true, src: 'https://analytics.manulitics.com/script.js', 'data-website-id': '8871eadf-4414-4baf-b83a-9f3da27b97fe' },
				},
			],
			logo: {
				src: './src/assets/karajan-orbit.svg',
			},
			favicon: '/favicon-robot.svg',
			defaultLocale: 'root',
			locales: {
				root: { label: 'English', lang: 'en' },
				es: { label: 'Español', lang: 'es' },
			},
			social: [
				{ icon: 'github', label: 'GitHub', href: 'https://github.com/manufosela/karajan-code' },
			],
			customCss: ['./src/styles/custom.css'],
			// KJC-TSK-1350: the v3 archive pages say they are history (src/archive.mjs).
			components: { Banner: './src/components/ArchiveBanner.astro', Footer: './src/components/Footer.astro' },
			plugins: [
				starlightSidebarTopics([
					{
						label: 'Karajan v4',
						link: '/v4/install/',
						icon: 'rocket',
						items: [
							{
								label: 'Start here', translations: { es: 'Empieza aquí' },
								items: [
									{ label: 'Install', slug: 'v4/install', translations: { es: 'Instalación' } },
									{ label: 'Why it installs whole', slug: 'v4/why-whole', translations: { es: 'Por qué se instala entero' } },
									{ label: 'Work with your agent', slug: 'v4/working-with-your-agent', translations: { es: 'Trabaja con tu agente' } },
								],
							},
							{
								label: 'The pieces', translations: { es: 'Las piezas' },
								items: [
									{ label: 'Overview', slug: 'pieces', translations: { es: 'Visión general' } },
									{ label: 'The Sentinel', slug: 'pieces/sentinel', translations: { es: 'El Sentinel' } },
									{ label: 'The ledger', slug: 'pieces/ledger', translations: { es: 'El ledger' } },
									{ label: 'Quality before the review', slug: 'pieces/quality', translations: { es: 'Calidad antes de la revisión' } },
									{ label: 'The cross review', slug: 'pieces/cross-review', translations: { es: 'La revisión cruzada' } },
									{ label: 'The Steward', slug: 'pieces/steward', translations: { es: 'El Steward' } },
									{ label: 'The project RAG', slug: 'pieces/rag', translations: { es: 'El RAG del proyecto' } },
									{ label: 'The board and the cards', slug: 'pieces/board', translations: { es: 'El board y las cards' } },
									{ label: 'Human acts', slug: 'pieces/human-acts', translations: { es: 'Los actos humanos' } },
									{ label: 'What kj installs in your agent', slug: 'pieces/agent-setup', translations: { es: 'Lo que kj instala en tu agente' } },
								],
							},
							{
								label: 'The method', translations: { es: 'El método' },
								items: [
									{ label: 'The gates', slug: 'v4/gates', translations: { es: 'Los gates' } },
									{ label: 'Governance', slug: 'v4/governance', translations: { es: 'Gobernanza' } },
									{ label: 'Coordination patterns', slug: 'v4/coordination-patterns', translations: { es: 'Patrones de coordinación' } },
									{ label: 'Lanes', slug: 'guides/lanes', translations: { es: 'Carriles' } },
									{ label: 'The operating contract', slug: 'guides/operating-contract', translations: { es: 'El contrato de funcionamiento' } },
									{ label: 'The Sentinel', slug: 'guides/sentinel', translations: { es: 'El Sentinel' } },
									{ label: 'Observability and review truth', slug: 'guides/observability', translations: { es: 'Observabilidad y veracidad de las reviews' } },
									{ label: 'Hardening against AI', slug: 'guides/hardening-against-ai', translations: { es: 'Blindar frente a IA' } },
									{ label: 'The HU-Board', slug: 'guides/hu-board', translations: { es: 'El HU-Board' } },
									{ label: 'Linear as the kj board', slug: 'guides/linear-board', translations: { es: 'Linear como board de kj' } },
									{ label: 'The coordinated release', slug: 'guides/coordinated-release', translations: { es: 'La release coordinada' } },
									{ label: 'Move to Node 24', slug: 'guides/node-24', translations: { es: 'Pasar a Node 24' } },
									{ label: 'Working without kj', slug: 'guides/working-without-kj', translations: { es: 'Trabajar sin kj' } },
								],
							},
							{
								label: 'Try it', translations: { es: 'Pruébalo' },
								items: [
									{ label: 'Recommended setup', slug: 'guides/recommended-setup', translations: { es: 'Configuración recomendada' } },
								],
							},
							{
								label: 'Reference', translations: { es: 'Referencia' },
								items: [
									{ label: 'Command reference', slug: 'v4/commands', translations: { es: 'Referencia de comandos' } },
									{ label: 'Migrating to 5.0', slug: 'v4/migration', translations: { es: 'Migrar a la 5.0' } },
									{ label: 'Unattended runs', slug: 'v4/headless', translations: { es: 'Ejecuciones desatendidas' } },
									{ label: 'Several claude, codex and gh accounts', slug: 'v4/accounts', translations: { es: 'Varias cuentas de claude, codex y gh' } },
									{ label: 'MCP server', slug: 'guides/mcp-server', translations: { es: 'Servidor MCP' } },
									{ label: 'Contributors', slug: 'contributors' },
								],
							},
						],
					},
					{
						label: 'kaRAGan (RAG)',
						link: '/karagan/',
						icon: 'seti:db',
						items: [
							{ label: 'Overview', slug: 'karagan', translations: { es: 'Visión general' } },
							{ label: 'RAG in 5 minutes', slug: 'karagan/quickstart', translations: { es: 'RAG en 5 minutos' } },
							{ label: 'Context strategies', slug: 'karagan/context-strategies', translations: { es: 'Estrategias de contexto' } },
							{ label: 'Serve and configure', slug: 'karagan/serve', translations: { es: 'Servir y personalizar' } },
							{ label: 'Sensitivity and privacy', slug: 'karagan/sensitivity', translations: { es: 'Sensibilidad y privacidad' } },
							{ label: 'Container and GCP', slug: 'karagan/deploy', translations: { es: 'Contenedor y GCP' } },
							{ label: 'Embeddable SDK', slug: 'karagan/sdk', translations: { es: 'SDK embebible' } },
						],
					},
					{
						label: 'Watch',
						link: '/watch/',
						icon: 'magnifier',
						items: [
							{ label: 'Overview', slug: 'watch', translations: { es: 'Visión general' } },
							{ label: 'Design and phases', slug: 'watch/design', translations: { es: 'Diseño y fases' } },
							{ label: 'Configuration', slug: 'watch/config', translations: { es: 'Configuración' } },
							{ label: 'Ingestion on merge', slug: 'watch/ingest', translations: { es: 'Ingesta por merge' } },
							{ label: 'Cross-repo impact', slug: 'watch/impact', translations: { es: 'Impacto cross-repo' } },
							{ label: 'Documentation drift', slug: 'watch/drift', translations: { es: 'Deriva de documentación' } },
							{ label: 'Eval and calibration', slug: 'watch/eval', translations: { es: 'Eval y calibración' } },
							{ label: 'Contract with the engine', slug: 'watch/engine-contract', translations: { es: 'Contrato con el motor' } },
						],
					},
					{
						label: 'atril',
						translations: { es: 'atril' },
						link: '/atril/overview/',
						icon: 'puzzle',
						items: [
							{ label: 'Overview', slug: 'atril/overview', translations: { es: 'Visión general' } },
							{ label: 'Find, install and remove', slug: 'atril/use', translations: { es: 'Buscar, instalar y quitar' } },
							{ label: 'Catalogs and marketplaces', slug: 'atril/catalogs', translations: { es: 'Catálogos y marketplaces' } },
							{ label: 'Lockfile, status and update', slug: 'atril/lockfile', translations: { es: 'Lockfile, status y update' } },
							{ label: 'rulesync and MCP server', slug: 'atril/integrations', translations: { es: 'rulesync y servidor MCP' } },
							{ label: 'Programmatic API', slug: 'atril/api', translations: { es: 'API programática' } },
							{ label: 'With the family', slug: 'atril/with-the-family', translations: { es: 'Con la familia' } },
						],
					},
					{
						label: { en: 'v3 — historical archive', es: 'v3 — archivo histórico' },
						link: '/getting-started/introduction/',
						icon: 'seti:folder',
						badge: { text: 'V3', variant: 'caution' },
						items: [
							{
								label: 'v3 archive', translations: { es: 'Archivo v3' },
								collapsed: true,
								items: ARCHIVE_PAGES,
							},
							// Starlight 0.39+: an autogenerated group is a labelled group holding the autogenerate entry.
							...ARCHIVE_GROUPS.map(({ label, translations, directory }) => ({ label, translations, collapsed: true, items: [{ autogenerate: { directory } }] })),
						],
					},
				]),
			],
		}),
	],
});
