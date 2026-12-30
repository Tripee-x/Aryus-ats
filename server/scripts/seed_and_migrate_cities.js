const prisma = require('../utils/prismaClient');
const { CANONICAL_CITIES, resolveCanonicalCity } = require('../utils/cityNormalizer');
const crypto = require('crypto');

async function seedAndMigrateCities() {
    console.log('=== Starting City Master Table Setup & Migration ===\n');

    // 1. Ensure public."City" table exists
    console.log('1. Ensuring public."City" table exists...');
    await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS public."City" (
            id TEXT PRIMARY KEY,
            name TEXT UNIQUE NOT NULL,
            state TEXT,
            country TEXT DEFAULT 'India',
            aliases TEXT DEFAULT '[]',
            "createdAt" TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW(),
            "updatedAt" TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
        );
    `);
    console.log('   public."City" table verified.\n');

    // 2. Ensure "cityId" columns exist on relevant tables
    console.log('2. Ensuring cityId columns exist...');
    await prisma.$executeRawUnsafe(`
        ALTER TABLE public."Candidate" 
        ADD COLUMN IF NOT EXISTS "cityId" TEXT;
    `);

    try {
        await prisma.$executeRawUnsafe(`
            ALTER TABLE resume_service."ParsedResumeCandidate" 
            ADD COLUMN IF NOT EXISTS "cityId" TEXT;
        `);
    } catch (e) {
        console.warn('   Note on ParsedResumeCandidate cityId:', e.message);
    }

    try {
        await prisma.$executeRawUnsafe(`
            ALTER TABLE resume_service.naukri_candidate_tracker 
            ADD COLUMN IF NOT EXISTS "cityId" TEXT;
        `);
    } catch (e) {
        console.warn('   Note on naukri_candidate_tracker cityId:', e.message);
    }
    console.log('   cityId columns verified on candidate tables.\n');

    // 3. Seed canonical cities
    console.log('3. Seeding canonical cities...');
    const cityMap = new Map(); // name.toLowerCase() -> City record

    for (const item of CANONICAL_CITIES) {
        const existing = await prisma.$queryRawUnsafe(
            `SELECT id, name FROM public."City" WHERE LOWER(name) = LOWER($1) LIMIT 1`,
            item.name
        );

        let cityId;
        if (existing.length > 0) {
            cityId = existing[0].id;
            await prisma.$executeRawUnsafe(
                `UPDATE public."City" 
                 SET state = $1, country = $2, aliases = $3, "updatedAt" = NOW() 
                 WHERE id = $4`,
                item.state, item.country, JSON.stringify(item.aliases), cityId
            );
        } else {
            cityId = crypto.randomUUID();
            await prisma.$executeRawUnsafe(
                `INSERT INTO public."City" (id, name, state, country, aliases, "createdAt", "updatedAt") 
                 VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
                cityId, item.name, item.state, item.country, JSON.stringify(item.aliases)
            );
        }

        cityMap.set(item.name.toLowerCase(), { id: cityId, name: item.name });
    }
    console.log(`   Seeded/verified ${CANONICAL_CITIES.length} canonical cities in City table.\n`);

    // Helper to get or create city
    async function getOrCreateCity(rawLocation) {
        const resolved = resolveCanonicalCity(rawLocation);
        if (!resolved || !resolved.name) return null;

        const key = resolved.name.toLowerCase();
        if (cityMap.has(key)) {
            return cityMap.get(key);
        }

        // Check if exists in DB
        const inDb = await prisma.$queryRawUnsafe(
            `SELECT id, name FROM public."City" WHERE LOWER(name) = LOWER($1) LIMIT 1`,
            resolved.name
        );

        if (inDb.length > 0) {
            const entry = { id: inDb[0].id, name: inDb[0].name };
            cityMap.set(key, entry);
            return entry;
        }

        // Insert new fallback city
        const newId = crypto.randomUUID();
        await prisma.$executeRawUnsafe(
            `INSERT INTO public."City" (id, name, state, country, aliases, "createdAt", "updatedAt") 
             VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
            newId, resolved.name, resolved.state, resolved.country || 'India', JSON.stringify([rawLocation.toLowerCase()])
        );
        const newEntry = { id: newId, name: resolved.name };
        cityMap.set(key, newEntry);
        return newEntry;
    }

    // 4. Migrate public."Candidate"
    console.log('4. Migrating public."Candidate" locations & cityId...');
    const candidates = await prisma.$queryRawUnsafe(`
        SELECT id, location FROM public."Candidate" WHERE location IS NOT NULL AND location != ''
    `);
    let candidateUpdated = 0;
    for (const c of candidates) {
        const city = await getOrCreateCity(c.location);
        if (city) {
            await prisma.$executeRawUnsafe(`
                UPDATE public."Candidate" 
                SET "cityId" = $1, location = $2, "updatedAt" = NOW() 
                WHERE id = $3
            `, city.id, city.name, c.id);
            candidateUpdated++;
        }
    }
    console.log(`   Updated ${candidateUpdated} / ${candidates.length} candidates in public."Candidate".\n`);

    // 5. Migrate resume_service."ParsedResumeCandidate"
    console.log('5. Migrating resume_service."ParsedResumeCandidate" locations & cityId...');
    try {
        const parsedCandidates = await prisma.$queryRawUnsafe(`
            SELECT id, location FROM resume_service."ParsedResumeCandidate" WHERE location IS NOT NULL AND location != ''
        `);
        let parsedUpdated = 0;
        for (const p of parsedCandidates) {
            const city = await getOrCreateCity(p.location);
            if (city) {
                await prisma.$executeRawUnsafe(`
                    UPDATE resume_service."ParsedResumeCandidate" 
                    SET "cityId" = $1, location = $2, "updatedAt" = NOW() 
                    WHERE id = $3
                `, city.id, city.name, p.id);
                parsedUpdated++;
            }
        }
        console.log(`   Updated ${parsedUpdated} / ${parsedCandidates.length} parsed resume candidates.\n`);
    } catch (e) {
        console.warn('   ParsedResumeCandidate migration notice:', e.message);
    }

    // 6. Migrate resume_service.naukri_candidate_tracker
    console.log('6. Migrating resume_service.naukri_candidate_tracker locations & cityId...');
    try {
        const naukriCandidates = await prisma.$queryRawUnsafe(`
            SELECT id, "currentLocation" FROM resume_service.naukri_candidate_tracker WHERE "currentLocation" IS NOT NULL AND "currentLocation" != ''
        `);
        let naukriUpdated = 0;
        for (const n of naukriCandidates) {
            const city = await getOrCreateCity(n.currentLocation);
            if (city) {
                await prisma.$executeRawUnsafe(`
                    UPDATE resume_service.naukri_candidate_tracker 
                    SET "cityId" = $1, "currentLocation" = $2, "updatedAt" = NOW() 
                    WHERE id = $3
                `, city.id, city.name, n.id);
                naukriUpdated++;
            }
        }
        console.log(`   Updated ${naukriUpdated} / ${naukriCandidates.length} naukri candidates.\n`);
    } catch (e) {
        console.warn('   naukri_candidate_tracker migration notice:', e.message);
    }

    console.log('=== City Master Setup & Migration Completed Successfully ===');
}

seedAndMigrateCities()
    .catch(err => {
        console.error('Migration failed:', err);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
