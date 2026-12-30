const prisma = require('../utils/resumePrismaClient');
const { CANONICAL_COMPANIES, resolveCanonicalCompany, isGarbageCompany } = require('../utils/companyNormalizer');

async function main() {
    console.log('=== Starting CompanyMaster Database Migration & Seeding ===');

    // 1. Create public."CompanyMaster" table if not exists
    await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS public."CompanyMaster" (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name TEXT NOT NULL UNIQUE,
            aliases TEXT NOT NULL DEFAULT '[]',
            industry TEXT,
            website TEXT,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    `);
    console.log('Verified public."CompanyMaster" table.');

    // 2. Add companyMasterId column to Candidate, ParsedResumeCandidate, and naukri_candidate_tracker
    await prisma.$executeRawUnsafe(`
        ALTER TABLE public."Candidate"
        ADD COLUMN IF NOT EXISTS "companyMasterId" UUID REFERENCES public."CompanyMaster"(id) ON DELETE SET NULL;
    `);
    await prisma.$executeRawUnsafe(`
        ALTER TABLE public."Candidate"
        ADD COLUMN IF NOT EXISTS "employer" TEXT;
    `);
    await prisma.$executeRawUnsafe(`
        ALTER TABLE resume_service."ParsedResumeCandidate"
        ADD COLUMN IF NOT EXISTS "companyMasterId" UUID;
    `);
    await prisma.$executeRawUnsafe(`
        ALTER TABLE resume_service.naukri_candidate_tracker
        ADD COLUMN IF NOT EXISTS "companyMasterId" UUID;
    `);
    console.log('Verified companyMasterId columns in all candidate tables.');

    // 3. Seed canonical companies
    console.log(`Seeding ${CANONICAL_COMPANIES.length} canonical companies...`);
    for (const comp of CANONICAL_COMPANIES) {
        await prisma.$executeRawUnsafe(`
            INSERT INTO public."CompanyMaster" (id, name, aliases, industry, "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), $1, $2, $3, NOW(), NOW())
            ON CONFLICT (name) DO UPDATE
            SET aliases = $2, industry = COALESCE($3, public."CompanyMaster".industry), "updatedAt" = NOW()
        `, comp.name, JSON.stringify(comp.aliases), comp.industry || null);
    }

    // Helper to get or create company in public."CompanyMaster"
    const companyCache = new Map();
    const existingMaster = await prisma.$queryRawUnsafe(`SELECT id, name FROM public."CompanyMaster"`);
    for (const c of existingMaster) {
        companyCache.set(c.name.toLowerCase(), c);
    }

    async function getOrCreateCompany(resolved) {
        if (!resolved || !resolved.name) return null;
        const key = resolved.name.toLowerCase();
        if (companyCache.has(key)) return companyCache.get(key);

        const inserted = await prisma.$queryRawUnsafe(`
            INSERT INTO public."CompanyMaster" (id, name, aliases, industry, "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), $1, $2, $3, NOW(), NOW())
            ON CONFLICT (name) DO UPDATE
            SET aliases = $2, "updatedAt" = NOW()
            RETURNING id, name
        `, resolved.name, JSON.stringify(resolved.aliases || [resolved.name.toLowerCase()]), resolved.industry || null);

        const record = inserted[0];
        companyCache.set(key, record);
        return record;
    }

    // 4. Migrate resume_service."ParsedResumeCandidate"
    console.log('Migrating resume_service."ParsedResumeCandidate"...');
    const parsedRows = await prisma.$queryRawUnsafe(`
        SELECT id, employer, metadata
        FROM resume_service."ParsedResumeCandidate"
    `);
    let parsedUpdated = 0;
    let parsedGarbageCleaned = 0;
    for (const row of parsedRows) {
        const rawEmployer = row.employer || row.metadata?.currentEmployer || row.metadata?.company || null;
        const resolved = resolveCanonicalCompany(rawEmployer);
        if (resolved) {
            const comp = await getOrCreateCompany(resolved);
            await prisma.$executeRawUnsafe(`
                UPDATE resume_service."ParsedResumeCandidate"
                SET "companyMasterId" = $1::uuid, employer = $2, "updatedAt" = NOW()
                WHERE id = $3
            `, comp.id, comp.name, row.id);
            parsedUpdated++;
        } else if (isGarbageCompany(rawEmployer) || (rawEmployer && !resolved)) {
            await prisma.$executeRawUnsafe(`
                UPDATE resume_service."ParsedResumeCandidate"
                SET "companyMasterId" = NULL, employer = NULL, "updatedAt" = NOW()
                WHERE id = $1
            `, row.id);
            parsedGarbageCleaned++;
        }
    }
    console.log(`Updated ${parsedUpdated}/${parsedRows.length} records in ParsedResumeCandidate (Cleaned ${parsedGarbageCleaned} garbage entries).`);

    // 5. Migrate resume_service.naukri_candidate_tracker
    console.log('Migrating resume_service.naukri_candidate_tracker...');
    const naukriRows = await prisma.$queryRawUnsafe(`
        SELECT id, "currentEmployer"
        FROM resume_service.naukri_candidate_tracker
    `);
    let naukriUpdated = 0;
    let naukriGarbageCleaned = 0;
    for (const row of naukriRows) {
        const resolved = resolveCanonicalCompany(row.currentEmployer);
        if (resolved) {
            const comp = await getOrCreateCompany(resolved);
            await prisma.$executeRawUnsafe(`
                UPDATE resume_service.naukri_candidate_tracker
                SET "companyMasterId" = $1::uuid, "currentEmployer" = $2, "updatedAt" = NOW()
                WHERE id = $3
            `, comp.id, comp.name, row.id);
            naukriUpdated++;
        } else if (isGarbageCompany(row.currentEmployer) || (row.currentEmployer && !resolved)) {
            await prisma.$executeRawUnsafe(`
                UPDATE resume_service.naukri_candidate_tracker
                SET "companyMasterId" = NULL, "currentEmployer" = NULL, "updatedAt" = NOW()
                WHERE id = $1
            `, row.id);
            naukriGarbageCleaned++;
        }
    }
    console.log(`Updated ${naukriUpdated}/${naukriRows.length} records in naukri_candidate_tracker (Cleaned ${naukriGarbageCleaned} garbage entries).`);

    // 6. Migrate public."Candidate"
    console.log('Migrating public."Candidate"...');
    const candRows = await prisma.$queryRawUnsafe(`
        SELECT id, email, employer
        FROM public."Candidate"
    `);
    let candUpdated = 0;
    for (const row of candRows) {
        let rawEmployer = row.employer;
        if (!rawEmployer && row.email) {
            const foundParsed = await prisma.$queryRawUnsafe(`
                SELECT employer, "companyMasterId" FROM resume_service."ParsedResumeCandidate"
                WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) AND employer IS NOT NULL LIMIT 1
            `, row.email);
            if (foundParsed.length > 0) {
                await prisma.$executeRawUnsafe(`
                    UPDATE public."Candidate"
                    SET "companyMasterId" = $1::uuid, employer = $2, "updatedAt" = NOW()
                    WHERE id = $3
                `, foundParsed[0].companyMasterId, foundParsed[0].employer, row.id);
                candUpdated++;
                continue;
            }
            const foundNaukri = await prisma.$queryRawUnsafe(`
                SELECT "currentEmployer", "companyMasterId" FROM resume_service.naukri_candidate_tracker
                WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) AND "currentEmployer" IS NOT NULL LIMIT 1
            `, row.email);
            if (foundNaukri.length > 0) {
                await prisma.$executeRawUnsafe(`
                    UPDATE public."Candidate"
                    SET "companyMasterId" = $1::uuid, employer = $2, "updatedAt" = NOW()
                    WHERE id = $3
                `, foundNaukri[0].companyMasterId, foundNaukri[0].currentEmployer, row.id);
                candUpdated++;
                continue;
            }
        }
        const resolved = resolveCanonicalCompany(rawEmployer);
        if (resolved) {
            const comp = await getOrCreateCompany(resolved);
            await prisma.$executeRawUnsafe(`
                UPDATE public."Candidate"
                SET "companyMasterId" = $1::uuid, employer = $2, "updatedAt" = NOW()
                WHERE id = $3
            `, comp.id, comp.name, row.id);
            candUpdated++;
        } else if (isGarbageCompany(rawEmployer)) {
            await prisma.$executeRawUnsafe(`
                UPDATE public."Candidate"
                SET "companyMasterId" = NULL, employer = NULL, "updatedAt" = NOW()
                WHERE id = $1
            `, row.id);
        }
    }
    console.log(`Updated ${candUpdated}/${candRows.length} records in public."Candidate".`);

    // 7. Remove orphaned unreferenced non-canonical rows and garbage rows in CompanyMaster
    console.log('Cleaning unreferenced duplicate and garbage rows in CompanyMaster...');
    const canonicalNames = CANONICAL_COMPANIES.map(c => c.name);

    await prisma.$executeRawUnsafe(`
        DELETE FROM public."CompanyMaster"
        WHERE LOWER(TRIM(name)) IN (
            '...', '-', '--', '---', 'none', 'n/a', 'na', 'null', 'undefined',
            'confidential', 'career confidential', 'aerospace industry', 'automotive industry', 'it industry', 'other'
        );
    `);

    const deletedOrphans = await prisma.$executeRawUnsafe(`
        DELETE FROM public."CompanyMaster"
        WHERE id::text NOT IN (
            SELECT DISTINCT "companyMasterId"::text FROM resume_service."ParsedResumeCandidate" WHERE "companyMasterId" IS NOT NULL
            UNION
            SELECT DISTINCT "companyMasterId"::text FROM resume_service.naukri_candidate_tracker WHERE "companyMasterId" IS NOT NULL
            UNION
            SELECT DISTINCT "companyMasterId"::text FROM public."Candidate" WHERE "companyMasterId" IS NOT NULL
        )
        AND name NOT IN (${canonicalNames.map(n => `'${n.replace(/'/g, "''")}'`).join(',')});
    `);
    console.log(`Removed unreferenced duplicate rows from CompanyMaster (count: ${deletedOrphans}).`);

    const totalCompanies = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int as count FROM public."CompanyMaster"`);
    console.log(`Total canonical companies in public."CompanyMaster": ${totalCompanies[0].count}`);

    await prisma.$disconnect();
    console.log('=== Company Migration & Seeding Completed Successfully ===');
}

main().catch(err => {
    console.error('Migration failed:', err);
    process.exit(1);
});
