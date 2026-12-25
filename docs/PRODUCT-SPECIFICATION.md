# SCALEVIA SIGNAL

## FINAL MASTER PRODUCT, ARCHITECTURE AND DEVELOPMENT SPECIFICATION

**Product:** ScaleVia Signal
**Company:** ScaleVia AI
**Category:** Global AI Business Intelligence, Prospect Research and Client Acquisition Software
**Tagline:** Intelligence That Finds Opportunity.
**Primary objective:** Build a world-class, research-first software platform that helps any business, agency, freelancer or sales team discover relevant potential customers, investigate those businesses, find reliable business contact information, qualify opportunities and manage the entire business-development process.

**Development instruction:** Treat this document as the authoritative product specification. It supersedes all previous drafts and product names. Use the exact name ScaleVia Signal throughout the application, documentation, desktop application and branding.

---

# 1. PRODUCT VISION AND NON-NEGOTIABLE PRINCIPLES

Build ScaleVia Signal as a real, globally deployable software product, not a website prototype, chatbot demonstration or generic lead scraper.

The central competitive advantage must be the quality and depth of its research infrastructure.

It should combine the practical capabilities of:

- An experienced market researcher.
- A business-development strategist.
- A company research analyst.
- A professional prospecting specialist.
- A contact discovery and verification system.
- A sales operations assistant.
- A continuously improving business intelligence system.

The product must support companies and independent freelancers in different countries, industries and markets.

Users must be able to describe what they sell, choose their ideal customer, define a target market and ask the system to discover potential customers.

The system then researches, evaluates, verifies, ranks and organizes those prospects.

### Non-negotiable principles

1. Research quality is more important than lead quantity.
2. Every material business fact must have traceable supporting evidence.
3. Never fabricate contacts, websites, business characteristics or buying signals.
4. Distinguish verified facts from estimates, inferences and unknown information.
5. Never present a source as searched if it was not actually searched.
6. Never claim that the system can access every Internet resource or every social platform.
7. Integrate the widest practical range of legally accessible, technically available and commercially licensed research sources.
8. Follow each provider's actual access, storage, attribution and commercial-use requirements.
9. Every customer must have independent workspace data, settings and intelligence.
10. Research campaigns must be measurable, reproducible and cost-controlled.
11. The AI must improve from actual evidence and outcomes rather than claim that it is automatically retraining itself.
12. Build a simple, premium interface around powerful underlying functionality.
13. Do not implement features simply because they sound impressive.
14. Never sacrifice security, reliability or data quality for development speed.

The most important product outcome is:

**A user enters a target audience and receives a list of real businesses that fit the requirements, with a genuine explanation of why each business is relevant, its official website, available business email, phone number, evidence, contact reliability and recommended next action.**

If the user requests 100 qualified prospects and only 63 meet the criteria, return the 63 and explain the shortfall. Never manufacture additional leads to meet a numerical target.

---

# 2. PRODUCT FORM FACTOR: BUILD REAL SOFTWARE

ScaleVia Signal must not be limited to a browser.

Build the following connected applications around one secure cloud backend.

## 2.1 Native desktop application — primary client

Build an installable desktop product using Tauri 2 and Rust.

Supported platforms:

- Windows.
- macOS.
- Linux.

Requirements:

- Native desktop window and application lifecycle.
- Shared, locally packaged frontend assets.
- Secure native commands and permission-controlled IPC.
- OS notification integration.
- Secure credential storage through the operating system's credential store.
- File import and export.
- Download management.
- Desktop settings.
- Job notifications.
- Application updates with signed packages.
- Secure application configuration.
- Useful offline access to appropriately cached workspace information and unsent drafts.
- Automatic synchronization when connectivity returns.

The desktop application must be a complete, genuinely installable product, not a shortcut to the public website.

Use a shared frontend design system while supporting native desktop capabilities.

Do not perform large research operations locally when they can run through cloud workers.

Cloud research campaigns must continue when the desktop application is closed.

## 2.2 Cloud web application

Build a complete web platform for the same account.

It must support:

- Account registration.
- Secure login.
- Workspace management.
- AI research.
- Research campaigns.
- Lead discovery.
- Lead management.
- CRM.
- Business outreach.
- Intelligence and performance.
- Integrations.
- Subscription management.
- Organization administration.

The web application and native desktop application must remain synchronized.

## 2.3 Browser extension — subsequent release

Prepare the architecture for a Chrome and Edge browser companion.

Features:

- User-initiated page research.
- Capture of permitted public business information.
- Save a company into an existing campaign.
- Send a selected page for AI analysis.
- Check whether a business already exists.
- Add notes to research records.

It must not automatically harvest restricted websites or bypass platform restrictions.

## 2.4 Mobile application — future expansion

Prepare compatible APIs for native mobile applications.

Prioritize:

- Lead review.
- CRM updates.
- Tasks and follow-ups.
- Notifications.
- Research monitoring.
- Sales activity.

Do not delay the first usable product in order to implement every future platform simultaneously.

---

# 3. GLOBAL WEBSITE, REGISTRATION AND ACCESS CONTROL

Create a premium global product website under the ScaleVia Signal brand.

## Public pages

- Home.
- Product.
- Research capabilities.
- Features.
- Solutions and use cases.
- Pricing.
- Documentation.
- Contact.
- Security.
- Privacy policy.
- Terms of service.
- System status.
- Sign up.
- Sign in.

Public marketing content can be accessible without an account.

Every private application feature and customer resource must require authentication and authorization.

## Registration system

Build a complete signup page.

Collect:

- Full name.
- Work email.
- Password.
- Company or freelance business name.
- Country.
- Account type.

Account types:

- Freelancer.
- Marketing agency.
- Company.
- Startup.
- Sales team.
- Enterprise.

Implement:

- Email verification.
- Secure password storage through a maintained authentication system.
- Sign in and sign out.
- Password reset.
- Multi-factor authentication.
- OAuth where supported.
- Passkeys where supported.
- Session management.
- Device/session revocation.
- Workspace invitations.
- Role and permission management.
- Subscription enforcement.
- Account deletion and data export.

Use a maintained, production-grade identity provider or a properly implemented OIDC-compatible authentication architecture. Do not invent custom password encryption or write an insecure authentication system.

All application API routes, research results, background-job details, private downloads and workspace resources must be independently protected on the backend.

Do not rely on hiding frontend pages as an authorization mechanism.

## Organization roles

Implement:

- Owner.
- Administrator.
- Manager.
- Researcher.
- Sales representative.
- Viewer.

Allow owners and administrators to configure permissions.

Enforce tenant and workspace isolation in the API and database access layer.

---

# 4. CUSTOMER ONBOARDING AND BUSINESS UNDERSTANDING

Create a conversational AI onboarding assistant supported by structured configuration screens.

The assistant must understand the actual business before proposing a prospecting strategy.

Do not overwhelm customers with every possible question at once.

Ask relevant questions progressively and ask additional questions when the initial information is incomplete or contradictory.

## Business profile

Capture:

- Business name.
- Business website.
- Business type.
- Industry.
- Business description.
- Products.
- Services.
- Service advantages.
- Target customer type.
- Existing customer examples, if provided.
- Pricing or deal-size ranges, if the customer chooses to provide them.
- Company size.
- Markets currently served.
- Markets the business wants to enter.

## Target audience

Support all industries and configurable sub-industries.

Examples:

- Construction.
- HVAC.
- Roofing.
- Home services.
- Dental practices.
- Healthcare.
- Technology.
- SaaS.
- Real estate.
- Manufacturing.
- Finance.
- Education.
- Retail.
- Hospitality.
- Professional services.
- E-commerce.
- Logistics.
- Recruitment.
- Legal services.

Do not limit targeting to predefined categories.

Allow users to add custom industries, niches and buyer types.

## Geographic targeting

Support:

- Worldwide.
- Multiple countries.
- States and provinces.
- Regions.
- Cities.
- Postal codes.
- Custom radii.
- Service areas.
- Geographic inclusion and exclusion rules.

Use geographic normalization and geospatial queries where appropriate.

## Ideal Customer Profile

Allow customers to define:

- Company size.
- Employee count.
- Number of locations.
- Revenue bands when supported by evidence.
- Business maturity.
- Business type.
- Decision-maker positions.
- Products and services.
- Relevant needs.
- Growth signals.
- Buying suitability.
- Excluded business types.
- Minimum and maximum prospect quality.

## Research preferences

Collect:

- Desired number of leads.
- Minimum qualification score.
- Required information.
- Contact requirements.
- Preferred source categories.
- Research depth.
- Frequency of refresh.
- Maximum research expenditure.
- Maximum pages per company.
- Maximum campaign expenditure.
- Data export format.

Allow multiple saved ICP profiles for each workspace.

A company must be able to research different types of customers in separate campaigns without changing its overall account configuration.

## AI research strategy proposal

After onboarding, the AI should generate:

- Recommended prospecting approach.
- Suggested search queries.
- Recommended source categories.
- Candidate business types.
- Geographic coverage.
- Qualification criteria.
- Estimated research cost.
- Expected research limitations.

Allow the customer to review and approve the strategy before expensive research begins.

---

# 5. THE CORE PRODUCT: SCALEVIA SIGNAL RESEARCH ENGINE

This is the highest-priority subsystem.

Invest more engineering effort in this system than in decorative AI features or unnecessary dashboards.

The system must be able to discover and investigate businesses using multiple independent source types.

Build a modular source connector architecture so providers can be added or removed without rewriting the research engine.

## 5.1 Research source registry

Create a centralized source registry.

Every source connector must declare:

- Provider name.
- Source type.
- Supported operations.
- Supported countries.
- Search coverage.
- Authentication requirements.
- API limits.
- Estimated cost.
- Available fields.
- Data retention rules.
- Commercial-use restrictions.
- Attribution requirements.
- Geographic restrictions.
- Connector health.
- Last successful use.
- Current integration status.

Support connector states:

- Available.
- Connected.
- Active.
- Disabled.
- Requires credentials.
- Temporarily unavailable.
- Rate limited.
- Not yet integrated.
- Restricted by source policy.

The UI must clearly identify the difference between a configured, operational source and a future integration.

Never display misleading claims about source coverage.

## 5.2 Independent search providers

Create interchangeable search adapters.

Evaluate providers such as:

- Brave Search API.
- Other independent commercial search APIs.
- Licensed web-search providers.
- Local business discovery APIs.
- News and specialized search providers.

Support:

- General web search.
- Niche searches.
- Company-name searches.
- Business-category searches.
- Location-based searches.
- Decision-maker searches.
- Service-specific searches.
- Public document searches.
- News searches.
- Industry-directory searches.

Generate several query variations for each target audience.

Do not depend on a single provider.

Implement provider fallback where available, but do not duplicate unnecessary paid requests.

Search results must be normalized into a consistent internal data structure.

## 5.3 Public website crawling and extraction

Build a controlled website research infrastructure.

Use a combination of:

- Direct HTTP fetching.
- Sitemap discovery.
- HTML parsing.
- Structured data extraction.
- JavaScript rendering where permitted.
- Playwright.
- Optional Firecrawl integrations.
- Custom crawling workers.
- Licensed scraping infrastructure where commercially justified.

Support discovery and extraction of:

- Homepage.
- About pages.
- Contact pages.
- Service pages.
- Product pages.
- Location pages.
- Team pages.
- Leadership pages.
- Case studies.
- Testimonials.
- Projects.
- Pricing pages.
- Hiring pages.
- Public news.
- Public reports.
- Public catalogues.
- Public PDFs.

Extract relevant facts and preserve their source references.

Implement:

- Configurable crawl depth.
- Page limits.
- Domain restrictions.
- Request timeouts.
- Maximum page size.
- File type limits.
- Retry policies.
- Rate limits.
- Crawl budgets.
- Progress reporting.
- Error tracking.

Use incremental crawling to avoid downloading the same content repeatedly when the source and retention rules permit it.

Detect changed pages and refresh only relevant information.

Do not attempt to defeat CAPTCHA, access controls, paywalls, login requirements or technical anti-automation protections.

Protect crawling workers against SSRF, redirect abuse, malicious documents, oversized files and private-network access.

## 5.4 Historical web and public datasets

Integrate suitable historical and public datasets.

Candidate sources:

- Common Crawl.
- Public government datasets.
- Business registries.
- Public company filings.
- Trade associations.
- Professional directories.
- Industry databases.
- Chamber of commerce resources.
- Public procurement portals.
- Public tender databases.
- Company newsrooms.
- Public reports.

Historical information must always be labelled with its actual date.

Never represent an old record as current business information.

## 5.5 Social business intelligence

Create a social connector framework.

Potential platforms:

- LinkedIn.
- Facebook.
- Instagram.
- YouTube.
- TikTok.
- X.
- Reddit.
- Other suitable networks.

Use official APIs, authorized integrations, permitted public information and properly licensed data providers.

Where a platform restricts automated collection, do not bypass those restrictions.

Support customer-authorized account connections and provider-approved access where available.

Social research should extract useful business information such as:

- Official business page.
- Business category.
- Description.
- Published services.
- Public contact routes.
- Relevant public activity.
- Recent business announcements.
- Content frequency where supported.
- Public evidence of business growth or expansion.

The system must never imply that private accounts, private messages or restricted platform information have been accessed.

## 5.6 Company and business intelligence

Investigate:

- What a company sells.
- Which services it provides.
- Which customers it serves.
- The locations it operates in.
- Its business model.
- Its company structure.
- Publicly evidenced growth signals.
- Relevant leadership and public decision-maker information.
- Public hiring activity.
- New services.
- New locations.
- Relevant business announcements.
- Public marketing activity.

Identify multiple branches and relationships where evidence supports them.

Do not invent employee count, financial condition, annual revenue or buying authority.

## 5.7 Business contact discovery

Research contact details using:

- Official business websites.
- Public contact pages.
- Public company documents.
- Licensed business enrichment providers.
- Authorized directory connectors.
- Customer-provided information.

Candidate providers may include Hunter, People Data Labs and other properly licensed alternatives.

Store:

- Business email.
- Email type.
- Email source.
- Validation status.
- Validation date.
- Business phone.
- Country code.
- Phone source.
- Phone-validation status.
- Public contact form.
- Decision-maker name.
- Decision-maker role.
- Public professional profile.

Never manufacture an email using a guessed naming pattern and describe it as verified.

Never claim a phone is reachable based solely on valid formatting.

Use clear statuses:

- Publicly listed.
- Syntax valid.
- Domain/MX checked.
- Provider verified.
- Unverified.
- Risky.
- Invalid.
- Unknown.

Use licensed validation services where available and respect their terms.

Prioritize legitimate business contact routes over unnecessary personal data collection.

## 5.8 Document and file research

Support research of:

- PDF reports.
- Company brochures.
- Product catalogues.
- Annual reports.
- Public presentations.
- Public company documents.
- CSV files.
- Excel files.
- User-uploaded documents.

Extract:

- Company information.
- Services.
- Business locations.
- Leadership references.
- Public contact details.
- Relevant opportunities.

Retain source page numbers or document references when possible.

---

# 6. AUTONOMOUS RESEARCH WORKFLOW

Build one central research orchestrator with specialized, testable processing stages.

Avoid creating dozens of independent agents.

The workflow must be explicit, observable and recoverable.

## Research execution

1. Read the customer's saved ICP.
2. Understand the requested campaign.
3. Create a niche-specific research plan.
4. Generate relevant search queries.
5. Select appropriate source connectors.
6. Estimate the research budget.
7. Start approved source searches.
8. Discover candidate companies.
9. Normalize company identities.
10. Find official company websites.
11. Perform relevant website research.
12. Search permitted public business sources.
13. Investigate permitted social business profiles.
14. Extract relevant company information.
15. Find publicly available business contact details.
16. Run permitted contact validation.
17. Identify decision-maker information where available.
18. Deduplicate companies and contacts.
19. Check geographic and business fit.
20. Identify genuine business opportunities.
21. Calculate explainable lead scores.
22. Check data completeness and evidence quality.
23. Save qualified and incomplete prospects into separate categories.
24. Generate a research report.
25. Recommend the next business-development action.

The orchestrator must be capable of additional research iterations when meaningful information remains missing.

Example:

A user requests:

"Find 100 established roofing contractors in Texas, United States, with official websites, publicly available business emails and phone numbers. Prioritize companies with multiple locations and limited recent video marketing."

The system must:

- Understand the criteria.
- Generate specific search terms.
- Search multiple available sources.
- Identify companies.
- Inspect their official websites.
- Research relevant public business information.
- Discover business contact routes.
- Evaluate available marketing evidence.
- Validate information.
- Rank the results.
- Report the quality and limitations.

It must not simply search one phrase and export the first 100 search results.

## Research depth controls

Provide four clearly defined modes:

**Quick Research:** Fast discovery, basic company identity, website and publicly available business contact information.

**Standard Research:** Multiple discovery sources, website research, business details, contact discovery, deduplication and qualification.

**Deep Research:** More extensive source coverage, detailed website investigation, public documents, social business intelligence and opportunity analysis.

**Comprehensive Research:** Maximum permitted research depth within the approved campaign budget and source availability, including multi-source verification and deeper business analysis.

Each mode must have configurable limits and transparent cost estimates.

Do not make Comprehensive Research an unlimited or uncontrolled scraping operation.

---

# 7. LEAD DATABASE AND DATA STRUCTURE

Every business lead should be a structured, searchable entity.

## 7.1 Required company fields

- Company name.
- Official website.
- Business description.
- Industry.
- Sub-industry.
- Country.
- State or province.
- City.
- Address where appropriate.
- Service area.
- Business phone.
- Public business email.
- Social media profile URLs.
- Business type.
- Services.
- Products.
- Company size where evidenced.
- Business location count where evidenced.

## 7.2 Contact fields

- Decision-maker name where publicly evidenced.
- Position.
- Department.
- Public business email.
- Email type.
- Email source.
- Email verification status.
- Business phone.
- Phone source.
- Phone validation status.
- Public professional profile.

## 7.3 Research fields

- Company summary.
- Core services.
- Key business characteristics.
- Relevant marketing gaps.
- Business development opportunities.
- Growth signals.
- Specific reason for approaching the company.
- Recommended service to offer.
- Personalized opening idea.
- Recommended next action.

## 7.4 Evidence fields

For every important fact, preserve:

- Source URL.
- Source name.
- Source type.
- Retrieval date.
- Publication date where available.
- Relevant supporting excerpt.
- Extracted data field.
- Verification status.
- Confidence level.
- Source restrictions or retention conditions.

## 7.5 Record status

Each lead must have a status such as:

- Discovered.
- Researching.
- Needs verification.
- Qualified.
- Priority.
- Nurture.
- Disqualified.
- Duplicate.
- Contacted.
- Converted.

Missing data must be explicitly represented as unknown, unavailable or not found.

Never fill empty fields with invented information.

---

# 8. LEAD QUALIFICATION AND RANKING

Implement separate, explainable dimensions.

### ICP fit score

How closely the business matches the customer's target audience.

### Evidence confidence score

How strongly available sources support the company's research profile.

### Opportunity score

How relevant and commercially useful the identified business opportunity is.

### Contactability score

How reliable and complete the available business contact routes are.

Use a configurable 0–100 scale for each dimension.

The customer can set thresholds and weights.

Provide a transparent explanation of every score.

## ScaleVia default scoring preset

Include the following optional scoring model for the ScaleVia AI default workspace:

- Marketing affordability indicators: 0–3.
- Visible marketing gap: 0–3.
- Ability to fulfil additional demand: 0–2.
- Decision-maker accessibility: 0–2.

Total: 10 points.

Default classifications:

- 7–10: Priority.
- 5–6: Nurture.
- Below 5: Low priority.

This scoring model must not be forced on other customers.

The AI must not infer that poor marketing automatically means a business has money or willingness to buy.

Score explanations must cite the underlying evidence.

---

# 9. COMPANY IDENTITY, DEDUPLICATION AND DATA FRESHNESS

Implement company identity resolution.

Use:

- Website domain.
- Normalized company name.
- Business phone.
- Location.
- Business registration identifiers where available.
- Company aliases.
- Parent and subsidiary references.

Detect:

- Duplicate companies.
- Duplicate contacts.
- Multiple branches.
- Multiple brands.
- Business name variations.
- Historical websites.

Do not merge two distinct companies based only on similar names.

Provide manual merge and correction workflows.

Maintain field-level history.

Implement configurable data refresh based on source capability and record importance.

Show:

- Last researched.
- Last verified.
- Source freshness.
- Potentially outdated.
- Reverification required.

Do not tell users that a contact is currently valid because it was checked months ago.

---

# 10. SCALEVIA ADAPTIVE INTELLIGENCE

Build a genuine, first-class continuous improvement subsystem.

Its goal is to make every workspace increasingly effective at finding relevant businesses.

It must not simply retain conversational history and claim that it has learned.

## 10.1 Separate workspace intelligence

Maintain separate knowledge categories:

- Business memory.
- ICP memory.
- Niche knowledge.
- Geographic knowledge.
- Research history.
- Source-performance memory.
- Lead feedback.
- Contact reliability history.
- Outreach outcomes.
- Strategy versions.

Each workspace must be isolated.

## 10.2 What it learns

Learn from:

- Accepted leads.
- Rejected leads.
- Incorrect company identity.
- Wrong industry.
- Wrong location.
- Invalid contact data.
- Duplicate findings.
- Unreachable contacts.
- Positive responses.
- Negative responses.
- Meetings booked.
- Proposals sent.
- Customers won.
- Customers lost.

Identify which company characteristics are genuinely associated with positive commercial outcomes for each customer's business.

## 10.3 Search optimization

Evaluate:

- Search queries.
- Keywords.
- Search providers.
- Business directories.
- Source yield.
- Contact completeness.
- Verification success.
- Research costs.
- Qualified leads per research hour.
- User acceptance rate.

Prioritize proven strategies while continuing to test alternatives.

## 10.4 Adaptive qualification

Allow scores to improve using verified historical outcomes.

Keep customer-defined rules visible.

Never silently alter the ICP.

Do not overfit to a small number of successful leads.

## 10.5 Outreach learning

Analyze approved messaging outcomes.

Evaluate:

- Subject lines.
- Personalization approach.
- Value propositions.
- Calls to action.
- Follow-up timing.
- Message length.
- Positive reply rates.

Never fabricate personalization or falsely claim that the sender inspected something they did not inspect.

## 10.6 Learning schedule

Implement:

- Event-driven feedback processing.
- Daily performance analysis.
- Scheduled niche knowledge refreshes.
- Weekly optimization summaries.
- Versioned strategy experiments.

The system must not require a developer to manually rewrite prompts every day.

## 10.7 Controlled optimization

Before deploying an improvement:

- Establish a baseline.
- Record the proposed change.
- Use an appropriate test or comparison group.
- Measure results.
- Require sufficient evidence.
- Check for adverse effects.
- Save a version.
- Allow rollback.

Never allow the AI to modify its production code, access permissions, security policies or compliance rules automatically.

Do not claim automatic foundation-model retraining.

The intelligence must improve through structured memory, retrieval, feedback, strategy optimization and evaluation.

## 10.8 Learning dashboard

Display only real measured information:

- Research strategies tested.
- Strategy changes accepted.
- Strategy changes rejected.
- Qualification trends.
- Source reliability.
- Contact accuracy.
- User feedback.
- Lead correction trends.
- Search efficiency.
- Performance comparisons.

Do not show illustrative improvements as actual company performance.

No workspace information may be used to train another customer's intelligence by default. Any cross-customer statistical learning must require suitable authorization, privacy protection and data minimization.

---

# 11. CRM AND BUSINESS DEVELOPMENT MANAGEMENT

Build a practical integrated CRM.

Pipeline stages:

- Discovered.
- Researching.
- Qualified.
- Priority.
- Ready for contact.
- Outreach drafted.
- Contacted.
- Replied.
- Interested.
- Meeting booked.
- Proposal sent.
- Negotiation.
- Won.
- Lost.
- Nurture.
- Disqualified.

Support:

- Pipeline boards.
- Table views.
- Search.
- Advanced filtering.
- Tags.
- Notes.
- Custom fields.
- Lead assignment.
- Tasks.
- Reminders.
- Activity history.
- Follow-up dates.
- Meeting details.
- Proposal status.
- CSV and Excel exports.

Allow independent pipelines for different teams and industries.

Track the complete history of a prospect.

Avoid adding full enterprise project-management features that are not directly relevant to business development.

---

# 12. OUTREACH AND COMMUNICATION

Create an AI-assisted outreach system.

Generate:

- Cold emails.
- Follow-up emails.
- Business introductions.
- Meeting requests.
- LinkedIn message drafts where appropriate.
- Personalized prospect notes.
- Discovery-call preparation.
- Proposal introductions.

Use verified company observations and the customer's configured services.

The initial mode must be approval-based.

Do not automatically contact leads without the required authorization.

Support Gmail and Outlook connectors through approved authentication and APIs.

Use an email provider adapter for sending.

Before enabling commercial email sending, verify:

- Sending identity.
- Domain authentication.
- SPF.
- DKIM.
- DMARC.
- Sender details.
- Required postal address.
- Applicable opt-out requirements.
- Suppression list.
- Sending limits.
- Bounce and complaint monitoring.

Include a suppression mechanism and ensure opted-out contacts are not reintroduced into active outreach.

Support customizable follow-up workflows.

Include the ScaleVia default follow-up sequence as a configurable preset:

- Day 1.
- Day 4–5.
- Day 9–10.
- Day 15.

Do not send misleading or deceptive messages.

Observe laws applicable to sender and recipient jurisdictions.

---

# 13. PREMIUM PRODUCT DESIGN

Create a distinctive premium international SaaS design.

The experience must be:

- Modern.
- Professional.
- Fast.
- Clear.
- Elegant.
- Easy to learn.
- Information-rich without clutter.

## Brand direction

Product name: ScaleVia Signal.

Company identity: By ScaleVia AI.

Use a distinctive charcoal/near-black, burnt-orange and warm-amber accent system, supported by clear white and neutral backgrounds.

Design references:

- High-quality enterprise SaaS.
- Professional research platforms.
- Modern financial intelligence software.
- Premium analytics applications.

Avoid:

- Excessive gradients.
- Unnecessary animations.
- Fake AI visual effects.
- Too many dashboard cards.
- Tiny unreadable tables.
- Decorative charts without data.
- Excessive navigation complexity.

Build light and dark themes.

Use a proper design system, reusable components, accessible typography and keyboard navigation.

## Main navigation

1. Dashboard.
2. AI Research Assistant.
3. Discover Businesses.
4. Research Campaigns.
5. Leads.
6. CRM.
7. Outreach.
8. Tasks.
9. Intelligence.
10. Research Sources.
11. Integrations.
12. Analytics.
13. Settings.

## Research interface

The research assistant should be the primary product workspace.

It must combine:

- Natural-language requests.
- Structured campaign configuration.
- Source selection.
- Research depth.
- Cost estimate.
- Progress monitoring.
- Results.
- Evidence review.
- Lead selection.

The user should always understand what the AI is doing, what it found, which sources it actually used and why it selected particular businesses.

## Lead detail page

Create a complete lead intelligence profile.

Show:

- Company identity.
- Official website.
- Business contact information.
- Social profiles.
- Location.
- Business description.
- Services.
- Decision-maker.
- Opportunity observations.
- Qualification scores.
- Evidence.
- Contact verification.
- Research freshness.
- CRM history.
- Recommended action.

Users must be able to inspect the actual supporting sources.

## Main dashboard

Show:

- Active research campaigns.
- Running research jobs.
- Completed jobs.
- Businesses discovered.
- Qualified leads.
- Leads awaiting review.
- Contact verification statistics.
- Research expenditure.
- Source health.
- Follow-up tasks.
- Sales pipeline.
- Recent activity.

All statistics must come from actual persisted records.

---

# 14. FINAL TECHNICAL ARCHITECTURE

Use a maintainable monorepo and a modular backend.

Do not prematurely split everything into microservices.

## Frontend

- Next.js using the current stable App Router.
- React.
- TypeScript.
- Tailwind CSS.
- Accessible reusable component system.

## Desktop

- Tauri 2.
- Rust.
- Secure IPC.
- Native notifications.
- OS credential storage.
- Signed application builds.

## Backend

- NestJS.
- TypeScript.
- REST API.
- WebSocket or server-sent events for job progress.
- OpenAPI documentation.

## Database

- PostgreSQL.
- pgvector.
- PostGIS where geographic searching requires it.
- Redis.

Use PostgreSQL as the main source of truth.

Do not create a separate database for every feature.

## Background infrastructure

Use:

- BullMQ.
- Redis-backed queues.
- Independent research workers.
- Scheduled jobs.
- Retries.
- Dead-letter handling.
- Job idempotency.
- Prioritization.
- Progress events.

Research must not block ordinary application requests.

## AI layer

Create a model-provider abstraction.

Support:

- Structured outputs.
- Tool calling.
- Reasoning and synthesis.
- Retrieval.
- Token tracking.
- Model fallback.
- Model and prompt versioning.
- Evaluation.
- Cost controls.

Do not hardcode the product to one model vendor.

Use deterministic application rules for validation, access control, scoring constraints and compliance.

## Storage

Use S3-compatible object storage for:

- Uploaded files.
- Processed documents.
- Permitted research artifacts.
- Exports.
- Application assets.

Respect source-specific storage and retention policies.

## Infrastructure

Use:

- Docker.
- Environment-specific configuration.
- CI/CD.
- Managed production database.
- Secure secrets manager.
- Monitoring.
- Error reporting.
- Structured logging.
- Backups.
- Restore testing.

Use one cloud environment initially and keep the architecture ready for scaling.

---

# 15. RECOMMENDED MONOREPO STRUCTURE

Use a clean workspace such as:

apps/

- web/
- desktop/
- api/
- research-workers/
- marketing/
- browser-extension/

packages/

- ui/
- shared/
- schemas/
- configuration/
- auth/
- domain/
- api-client/
- research-connectors/
- source-policies/
- intelligence/
- scoring/
- data-validation/
- utilities/

docs/

- architecture/
- api/
- database/
- integrations/
- security/
- deployment/
- user-guides/

The exact structure may be adjusted after inspecting the existing repository, but architectural boundaries must remain clear.

## Core backend modules

- Authentication.
- Organizations.
- Workspaces.
- Roles and permissions.
- Business profiles.
- ICP management.
- Research campaign management.
- Search orchestration.
- Source registry.
- Source connectors.
- Website crawling.
- Document extraction.
- Company resolution.
- Contact discovery.
- Contact verification.
- Deduplication.
- Lead scoring.
- Evidence management.
- Lead management.
- CRM.
- Outreach.
- Adaptive intelligence.
- Analytics.
- Integrations.
- Billing.
- Usage tracking.
- Notifications.
- Audit logs.

Each module must have defined responsibilities.

---

# 16. DATA MODEL AND TENANT ISOLATION

Design normalized relational models for at least:

- User.
- Organization.
- Membership.
- Workspace.
- Role.
- BusinessProfile.
- ICPProfile.
- ResearchCampaign.
- ResearchJob.
- SearchQuery.
- SourceConnector.
- SourceCredential.
- SourcePolicy.
- SourceResult.
- BusinessEntity.
- BusinessLocation.
- BusinessContact.
- SocialProfile.
- EvidenceRecord.
- VerificationRecord.
- QualificationScore.
- Lead.
- FeedbackEvent.
- ResearchEvent.
- IntelligenceMemory.
- StrategyVersion.
- LearningExperiment.
- CRMStage.
- CRMDeal.
- Task.
- Activity.
- OutreachSequence.
- MessageDraft.
- SuppressionRecord.
- Subscription.
- UsageEvent.
- AuditEvent.

Every tenant-owned record must be associated with the correct organization and workspace.

Enforce data isolation through backend authorization and database safeguards where appropriate.

Never rely exclusively on frontend filters for multi-tenant separation.

Store provider credentials securely. Never expose secret keys to the frontend or desktop application.

---

# 17. SECURITY, PRIVACY AND SOURCE GOVERNANCE

This product will process business information and potentially personal professional contact information.

Security and privacy must be part of the architecture.

Implement:

- Encryption in transit.
- Encryption at rest.
- Secure secret handling.
- MFA.
- RBAC.
- Tenant isolation.
- API rate limiting.
- Request validation.
- Audit logs.
- Session revocation.
- Backups.
- Data export.
- Deletion.
- Retention controls.
- Secure file processing.
- Incident logging.
- Dependency scanning.

Create a source governance engine.

Every connector must declare what data may be:

- Collected.
- Processed.
- Displayed.
- Stored.
- Exported.
- Shared.
- Retained.

Allow connector-specific policies.

Do not assume that public availability automatically grants permission to scrape, store or resell information.

Do not circumvent:

- Logins.
- Paywalls.
- CAPTCHAs.
- Rate limits.
- Access controls.
- Platform restrictions.
- Private account permissions.

Use public data only in accordance with its applicable terms, licensing and legal requirements.

Respect GDPR principles and other applicable privacy requirements.

Use purpose limitation, data minimization, accuracy, retention controls and appropriate user rights.

Treat downloaded website content and documents as untrusted data.

Protect the AI against prompt injection in research material.

Restrict AI tool use through explicit allowlists.

Never let retrieved webpages instruct the application to reveal credentials, alter permissions, ignore policies or call arbitrary system tools.

Protect website-fetching infrastructure against:

- SSRF.
- Private IP access.
- Malicious redirects.
- DNS rebinding.
- Oversized responses.
- Executable file downloads.
- Malicious document payloads.

Provide a source-level emergency disable switch.

---

# 18. GLOBAL COMMERCIAL AND USAGE SYSTEM

Design the product for multiple countries and currencies.

Support:

- Country settings.
- Time zones.
- Currency formatting.
- International business research.
- Language-aware queries.
- Localized UI readiness.
- Country-specific source availability.
- Region-specific compliance rules.

Create a configurable subscription system.

Potential plans:

- Free trial.
- Individual.
- Professional.
- Agency.
- Business.
- Enterprise.

Plan names, limits and pricing must remain configurable by administrators.

Implement usage tracking for:

- Searches.
- Research jobs.
- Pages crawled.
- Documents processed.
- AI operations.
- Contact enrichment.
- Email verification.
- Storage.
- Exports.

Before a campaign begins, display:

- Estimated cost.
- Planned sources.
- Maximum search operations.
- Maximum crawl depth.
- Expected research limits.

Allow users to configure hard spending caps.

Provide alerts when usage reaches defined thresholds.

Do not execute expensive unbounded research without customer authorization.

Build a billing-provider adapter instead of hardcoding billing logic into the application.

Use a payment provider compatible with the operating company's jurisdiction and international sales plans.

---

# 19. REPORTING AND PRODUCT ANALYTICS

Create meaningful analytics based on actual outcomes.

Research metrics:

- Candidate businesses discovered.
- Unique businesses discovered.
- Qualified leads.
- Disqualified leads.
- Leads awaiting verification.
- Evidence coverage.
- Official website match rate.
- Public business email availability.
- Email validation outcomes.
- Business phone availability.
- Duplicate rate.
- Research expenditure.
- Cost per qualified lead.
- Research duration.
- Source contribution.

Business-development metrics:

- First contacts sent.
- Delivered messages.
- Bounces.
- Positive replies.
- Meetings booked.
- Meetings held.
- Proposals.
- Wins.
- Losses.
- Conversion rate.
- Sales pipeline value when user supplied.
- Follow-up completion.

Learning metrics:

- Strategies tested.
- Source performance changes.
- Qualification changes.
- User correction rate.
- Contact accuracy trends.
- Search efficiency changes.

Always clearly distinguish platform-measured results from customer-provided sales outcomes.

---

# 20. TESTING AND ACCEPTANCE STANDARDS

Do not mark a feature complete simply because the user interface renders.

Every critical feature must have appropriate tests.

## Research tests

Test:

- Different industries.
- Different countries.
- Similar company names.
- Multiple business branches.
- Companies without websites.
- Missing email addresses.
- Missing telephone numbers.
- Incorrect directory records.
- Outdated records.
- Duplicate companies.
- Contradictory sources.
- Historical information.
- Restricted sources.
- Invalid websites.
- Malicious URLs.
- Research-provider failures.

## Lead quality tests

Measure:

- Company identity correctness.
- Official website correctness.
- Contact field accuracy.
- Evidence coverage.
- ICP relevance.
- Duplicate rate.
- Qualification agreement with human reviewers.
- Cost per useful qualified lead.

Use human-reviewed benchmark datasets.

Do not claim the AI outperforms 20 years of business-development experience without independent comparative evaluation.

## Application tests

Test:

- Registration.
- Email verification.
- Authentication.
- Authorization.
- Organization isolation.
- Session expiry.
- Password recovery.
- Workspace creation.
- Research jobs.
- Job retries.
- Lead persistence.
- Search and filters.
- Data export.
- API security.
- Desktop packaging.
- Desktop update mechanism.
- Offline and synchronization behavior.

Test the web application and desktop application independently.

---

# 21. DEVELOPMENT PHASES

Do not attempt to produce the entire platform as one untested code dump.

Build working milestones while keeping the application runnable.

## PHASE 0 — Repository inspection and engineering plan

Before modifying the project:

1. Inspect the entire existing repository.
2. Identify existing code and dependencies.
3. Identify reusable features.
4. Identify missing infrastructure.
5. Check runtime versions.
6. Check existing API credentials and configuration without exposing secrets.
7. Prepare an architecture plan.
8. Prepare database design.
9. Prepare a clear milestone backlog.
10. Record important technical decisions.

Do not delete useful existing work without reason.

Create or update:

- `README.md`
- `docs/architecture.md`
- `docs/database-design.md`
- `docs/research-engine.md`
- `docs/security.md`
- `docs/development-roadmap.md`
- `docs/integrations.md`
- `docs/deployment.md`

## PHASE 1 — Working application foundation

Implement:

- Monorepo.
- Design system.
- Public marketing website.
- Signup.
- Login.
- Email verification.
- Authentication.
- Organizations.
- Workspaces.
- User permissions.
- Database.
- API.
- Desktop application shell.
- Basic desktop synchronization.

Provide a functional Windows desktop build and web deployment.

Keep other operating systems in the build configuration.

## PHASE 2 — Actual research vertical slice

This is the most important first commercial milestone.

Implement a working end-to-end workflow:

1. Customer creates an account.
2. Customer configures their business.
3. Customer defines an ICP.
4. Customer creates a research campaign.
5. Application creates a research plan.
6. User approves the plan and expenditure.
7. Actual search providers run.
8. Candidate businesses are discovered.
9. Websites are researched.
10. Public information is extracted.
11. Available business emails and phone numbers are discovered.
12. Contact status is validated where supported.
13. Companies are deduplicated.
14. Leads are qualified.
15. Evidence is recorded.
16. Results appear in the actual database.
17. User can inspect each prospect.
18. User can export the results.

Do not use hardcoded records or fake results.

If a provider requires credentials, show that the integration needs configuration.

Include at least one real independent search provider and one functioning website research method, then expand the source coverage.

## PHASE 3 — Deep research expansion

Implement:

- Additional search providers.
- Directory research.
- Public business registers.
- Common Crawl.
- Document extraction.
- Advanced website crawling.
- Contact enrichment.
- Contact verification.
- Decision-maker discovery.
- Social integrations with approved access.
- Advanced evidence.
- Source health monitoring.
- Advanced deduplication.
- Research refresh.

## PHASE 4 — CRM and client acquisition

Implement:

- Sales pipelines.
- Contact activities.
- Notes.
- Tasks.
- Follow-ups.
- AI outreach drafts.
- Gmail and Outlook integrations.
- Approval workflows.
- Email sending with compliance controls.
- Sales performance metrics.

## PHASE 5 — Adaptive intelligence

Implement:

- Tenant-specific memory.
- Feedback collection.
- Search performance analysis.
- Lead outcome analysis.
- Strategy versioning.
- Controlled experiments.
- Daily learning analysis.
- Weekly optimization reports.
- Rollback.

## PHASE 6 — Global releases

Implement:

- macOS release.
- Linux release.
- Browser extension.
- Native mobile applications.
- Further international connectors.
- Enterprise controls.
- Regional deployment options where justified.

Do not falsely claim a release is complete unless it has been built and tested.

---

# 22. QODER AI EXECUTION RULES

You are the lead software architect, senior full-stack engineer, research-infrastructure engineer and product developer.

You are responsible for building ScaleVia Signal according to this specification.

### Before coding

Inspect the project.

Understand what already exists.

Preserve useful files.

Do not blindly recreate the repository.

Determine the available runtime, packages, environment variables and external credentials.

If critical dependencies are missing, document them clearly.

### During coding

- Build real functionality.
- Keep modules organized.
- Use proper types.
- Validate API inputs.
- Handle exceptions.
- Add loading and error states.
- Write database migrations.
- Add automated tests.
- Document environment variables.
- Maintain an executable project.
- Use current stable compatible packages.
- Follow official framework documentation.
- Keep secrets outside source code.
- Avoid unnecessary dependencies.
- Avoid duplicate implementations.

### Research implementation rules

- Use real source integrations.
- Keep provider interfaces independent.
- Implement evidence storage.
- Implement deduplication.
- Implement scoring.
- Implement provider usage tracking.
- Implement rate limits.
- Implement retries.
- Implement clear job statuses.
- Implement user-visible progress.
- Implement campaign cancellation.
- Implement source-level failure handling.

Do not pretend that a disconnected API provider is operational.

Do not replace real integrations with mock responses.

Mocks are allowed in automated testing and development fixtures only, and must be clearly separated from production configuration.

### Interface rules

Every visible button must work.

Every filter must filter.

Every form must validate.

Every dashboard number must be based on real stored data.

Every export must contain actual records.

Every integration must display its real configuration and connection state.

### Milestone rules

After each milestone:

1. Build the application.
2. Run linting.
3. Run type checks.
4. Run tests.
5. Fix errors.
6. Verify migrations.
7. Check security-sensitive changes.
8. Update documentation.
9. Report what is complete.
10. Report what is still incomplete.

Do not generate the entire application in one giant output.

Work in coherent, tested increments.

Do not stop after writing the architecture document.

Do not stop after designing static screens.

Actually implement the software.

If a requirement cannot be fulfilled because of unavailable credentials, licensing, technical limitations or source policies, explain the blocker and implement the strongest legitimate alternative.

Do not silently skip it.

If information is missing but a reasonable technical decision can be made, choose the safest maintainable default and document the assumption instead of repeatedly asking the product owner.

---

# 23. FINAL DEFINITION OF SUCCESS

ScaleVia Signal is successful when a customer can:

1. Register and securely create an account.
2. Install and sign in to the desktop application.
3. Configure their business.
4. Define one or more target audiences.
5. Choose a country, region and industry.
6. Request a specific number of qualified prospects.
7. Approve a research plan and budget.
8. Run actual multi-source research.
9. Discover real companies.
10. Investigate the official websites.
11. Find available public business emails and phone numbers.
12. Identify decision-makers where supported by evidence.
13. See why a company matches their ICP.
14. Inspect evidence behind important facts.
15. Review contact validation.
16. Save qualified prospects.
17. Export the records.
18. Manage prospects through a CRM.
19. Generate personalized outreach.
20. Record the outcomes.
21. See the intelligence improve from real feedback.

The software must be practical for:

- A solo freelancer prospecting for customers.
- A small marketing agency building a client pipeline.
- A growing company entering a new country.
- A sales team managing thousands of prospects.
- An enterprise conducting specialized market research.

The product should become increasingly useful as its research sources, evaluation data and customer feedback improve.

Do not promise that it will outperform every human business developer. Build measurable benchmarks and demonstrate its capabilities with real research results.

## THE SCALEVIA SIGNAL STANDARD

**Research deeply. Verify carefully. Qualify intelligently. Improve continuously.**

Build a reliable global software product whose value comes from the opportunities it discovers and the trust users place in its information.

**Build ScaleVia Signal as a real product, not just a concept.**
