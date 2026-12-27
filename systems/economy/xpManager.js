const db = require('../../database');

function addXP(userId, amount) {
    db.prepare(`
        UPDATE users
        SET xp = xp + ?
        WHERE userId = ?
    `).run(amount, userId);
    try {
        require('../leveling/weeklyXp').recordWeeklyXP(userId, amount);
        require('../leveling/yearlyRecap').recordBonusXP(userId, amount);
    } catch (error) {
        console.error('XP tracking failed:', error.message);
    }
}

function getXP(userId) {
    return db.prepare(`
        SELECT xp, level, prestigeLevel
        FROM users
        WHERE userId = ?
    `).get(userId);
}

module.exports = { addXP, getXP };