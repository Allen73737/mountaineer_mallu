/** Page and limit from the query string, kept inside sane bounds (?page=-1 used to reach the database and fail). */
export const paginate = (query, defaultLimit, maxLimit) => {
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.min(Math.max(1, parseInt(query.limit, 10) || defaultLimit), maxLimit);
    return { page, limit, skip: (page - 1) * limit };
};
